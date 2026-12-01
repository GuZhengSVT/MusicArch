const catalog = document.getElementById('catalog');
const filters = document.getElementById('filters');
const query = document.getElementById('query');
const tagFilters = Array.from(filters.querySelectorAll('[data-tag-filter]'));
const fields = [query, ...tagFilters];
const collection = document.getElementById('collection');
const results = document.getElementById('results');
const tracks = document.getElementById('tracks');
const empty = document.getElementById('empty-results');
const pager = document.getElementById('page-nav');
const previous = document.getElementById('previous-page');
const next = document.getElementById('next-page');
const pageLabel = document.getElementById('page-label');
const { view, firstPage, source } = catalog.dataset;
const initialPage = Number(catalog.dataset.page);
const initialPages = Number(catalog.dataset.pages);
const pageSize = Number(catalog.dataset.pageSize);
const rowChunkSize = Number(catalog.dataset.rowChunkSize);
const chunkConcurrency = 4;
const initialEmpty = empty.textContent;
const normalize = (text) => text.normalize('NFKC').toLocaleLowerCase().trim();
const unfilteredUrl = (page) => page === 1 ? firstPage : `${firstPage}page/${page}/`;

let searchIndex;
let pending;
let inputTimer;
let visiblePage = initialPage;

async function fetchPart(file, signal) {
  const response = await fetch(source + file, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

function filterParams() {
  return new URLSearchParams(fields.filter((field) => field.value.trim())
    .map((field) => [field.name, field.value]));
}

function filteredUrl(params, page) {
  const urlParams = new URLSearchParams(params);
  if (page > 1) urlParams.set('page', page);
  return `?${urlParams}`;
}

function showPager(page, pages, pageUrl) {
  pager.hidden = pages < 2;
  pageLabel.textContent = `第 ${page} / ${pages} 页`;
  previous.hidden = page === 1;
  next.hidden = page === pages;
  if (!previous.hidden) previous.href = pageUrl(page - 1);
  if (!next.hidden) next.href = pageUrl(page + 1);
}

async function showUnfilteredPage(page, saveHistory = false) {
  clearTimeout(inputTimer);
  pending?.abort();
  pending = new AbortController();
  const { signal } = pending;
  const url = unfilteredUrl(page);
  tracks.setAttribute('aria-busy', 'true');

  try {
    const rows = visiblePage === page ? null : await (await fetchPart(`${page}.html`, signal)).text();
    if (signal.aborted) return;

    if (saveHistory) history.pushState(null, '', url);
    else if (location.pathname !== url || location.search) history.replaceState(null, '', url);
    if (rows !== null) tracks.innerHTML = rows;
    visiblePage = page;
    empty.hidden = tracks.childElementCount > 0;
    empty.textContent = initialEmpty;
    results.hidden = true;
    showPager(page, initialPages, unfilteredUrl);
    if (saveHistory) document.getElementById('songs-title').focus();
  } catch {
    if (!signal.aborted) location.assign(url);
  } finally {
    if (!signal.aborted) tracks.removeAttribute('aria-busy');
  }
}

function element(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function renderTrack(track, index) {
  const row = element('li', 'track');
  const title = element('h3', '', track.title);
  if (view !== 'all') {
    row.value = index + 1;
    title.dataset.position = index + 1;
  }
  const name = element('div', 'track-name');
  name.append(title);
  if (track.version) name.append(element('span', 'version', track.version));
  if (track.status === 'unresolved') name.append(element('span', 'availability', '详情待补'));
  if (track.status === 'unavailable') name.append(element('span', 'availability', '已下架或不可用'));
  row.append(name, element('p', 'credit', track.artist || '艺人未知'));

  if (track.album) {
    const album = element('p', 'album', track.album);
    if (track.release_date) album.append(' ', element('span', '', `· ${track.release_date}`));
    row.append(album);
  }
  const tags = element('div', 'track-tags');
  for (const tag of track.tags) tags.append(element('span', '', tag));
  const links = element('ul', 'links');
  links.setAttribute('aria-label', '平台来源');
  for (const link of track.links) {
    const item = element('li');
    if (link.url) {
      const anchor = element('a', '', link.platform);
      anchor.href = link.url;
      const arrow = element('span', '', ' ↗');
      arrow.setAttribute('aria-hidden', 'true');
      anchor.append(arrow);
      item.append(anchor);
    } else {
      item.append(element('span', '', `${link.platform} · 无原曲链接`));
    }
    if (link.status !== track.status) {
      if (link.status === 'unavailable') item.append(element('small', '', '不可用'));
      if (link.status === 'unresolved') item.append(element('small', '', '详情待补'));
    }
    links.append(item);
  }
  row.append(tags, links);
  return row;
}

async function matchingRows(indices, signal) {
  const chunks = new Map();
  for (const index of indices) {
    const chunk = Math.floor(index / rowChunkSize) + 1;
    if (!chunks.has(chunk)) chunks.set(chunk, []);
    chunks.get(chunk).push(index);
  }
  const groups = [...chunks];
  const rows = new Array(groups.length);
  let nextGroup = 0;

  async function loadChunks() {
    while (nextGroup < groups.length && !signal.aborted) {
      const group = nextGroup++;
      const [chunk, matches] = groups[group];
      const data = await (await fetchPart(`rows-${chunk}.json`, signal)).json();
      if (signal.aborted) return;
      rows[group] = matches.map((index) => renderTrack(data[index % rowChunkSize], index));
    }
  }

  await Promise.all(Array.from({length: Math.min(chunkConcurrency, groups.length)}, loadChunks));
  return rows.flat();
}

async function loadSearchIndex() {
  const index = await (await fetchPart('search-index.json')).json();
  for (const row of index) row[0] = normalize(row[0]);
  return index;
}

async function update(requestedPage = 1, focus = false) {
  clearTimeout(inputTimer);
  const params = filterParams();
  if (!params.size) return showUnfilteredPage(1);

  pending?.abort();
  pending = new AbortController();
  const { signal } = pending;
  const words = normalize(query.value).split(/\s+/u).filter(Boolean);
  const selectedTags = tagFilters.map((filter) => filter.value).filter(Boolean);
  results.textContent = '正在筛选歌曲…';
  results.hidden = false;
  tracks.setAttribute('aria-busy', 'true');

  try {
    searchIndex ??= loadSearchIndex().catch((error) => {
      searchIndex = undefined;
      throw error;
    });
    const index = await searchIndex;
    if (signal.aborted) return;

    const matches = [];
    index.forEach(([text, tags], row) => {
      if (selectedTags.every((tag) => tags.includes(tag)) && words.every((word) => text.includes(word))) matches.push(row);
    });

    const pages = Math.max(1, Math.ceil(matches.length / pageSize));
    const page = Math.min(requestedPage, pages);
    const offset = (page - 1) * pageSize;
    const rows = await matchingRows(matches.slice(offset, offset + pageSize), signal);
    if (signal.aborted) return;

    tracks.replaceChildren(...rows);
    visiblePage = null;
    empty.hidden = matches.length > 0;
    empty.textContent = '没有符合筛选条件的歌曲。';
    results.textContent = view === 'all' ? `找到 ${matches.length} 首歌曲` : `找到 ${matches.length} 个歌单位置`;
    showPager(page, pages, (number) => filteredUrl(params, number));
    history.replaceState(null, '', filteredUrl(params, page));
    if (focus) document.getElementById('songs-title').focus();
  } catch (error) {
    if (signal.aborted) return;
    results.textContent = '筛选结果加载失败，请重试。';
  } finally {
    if (!signal.aborted) tracks.removeAttribute('aria-busy');
  }
}

function restoreFilters() {
  const urlParams = new URLSearchParams(location.search);
  for (const field of fields) {
    const value = urlParams.get(field.name) ?? '';
    field.value = field === query || Array.from(field.options).some((option) => option.value === value) ? value : '';
  }
  const page = Number(urlParams.get('page'));
  return Number.isInteger(page) && page > 0 ? page : 1;
}

function pageFromPath(path) {
  return Number(path.match(/\/page\/(\d+)\/$/)?.[1]) || 1;
}

function queueSearch(event) {
  clearTimeout(inputTimer);
  pending?.abort();
  if (!event.isComposing) inputTimer = setTimeout(update, 140);
}

query.addEventListener('compositionend', queueSearch);
filters.addEventListener('submit', (event) => {
  event.preventDefault();
  update();
});
filters.addEventListener('input', (event) => {
  if (event.target === collection) {
    clearTimeout(inputTimer);
    pending?.abort();
    const params = filterParams();
    location.assign(collection.value + (params.size ? filteredUrl(params, 1) : ''));
  } else if (event.target === query) {
    queueSearch(event);
  } else {
    update();
  }
});
filters.addEventListener('reset', (event) => {
  event.preventDefault();
  if (view !== 'all') {
    location.assign(collection.options[0].value);
  } else {
    for (const field of fields) field.value = '';
    update();
  }
});
pager.addEventListener('click', (event) => {
  const link = event.target.closest('a');
  if (!link?.hasAttribute('href') || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  const url = new URL(link.href);
  if (filterParams().size) update(Number(url.searchParams.get('page')) || 1, true);
  else showUnfilteredPage(pageFromPath(url.pathname), true);
});
window.addEventListener('popstate', () => {
  const page = restoreFilters();
  if (filterParams().size) update(page);
  else showUnfilteredPage(pageFromPath(location.pathname));
});

filters.hidden = false;
const page = restoreFilters();
if (filterParams().size) update(page);
