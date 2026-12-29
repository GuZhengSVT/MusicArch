/**
 * Login-free NetEase Cloud Music lyrics fetcher with bounded LRU cache.
 *
 * Strictly SSRF-safe: only requests hardcoded NetEase public endpoints:
 * - https://interface.music.163.com/api/song/lyric
 * - https://music.163.com/api/search/get/web
 *
 * Holds zero credentials, cookies, or user tokens.
 * Shared by playback-service (/lyrics) and Vite dev middleware (/__dev-lyrics).
 */

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const NETEASE_LYRIC_ENDPOINT = "https://interface.music.163.com/api/song/lyric";
const NETEASE_SEARCH_ENDPOINT = "https://music.163.com/api/search/get/web";
const NETEASE_REFERER = "https://music.163.com/";

export const NETEASE_ID_RE = /^\d{1,15}$/;

const MAX_CACHE_ENTRIES = 250;
const HIT_TTL_MS = 30 * 60 * 1000;
const MISS_TTL_MS = 2 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

/** @type {Map<string, { value: object, expiresAt: number }>} */
const lruCache = new Map();
/** @type {Map<string, Promise<object>>} */
const inFlight = new Map();

const VARIANT_KEYWORDS = [
  "live",
  "现场",
  "翻唱",
  "cover",
  "伴奏",
  "instrumental",
  "off vocal",
  "dj",
  "remix",
  "sped up",
  "纯音乐",
  "钢琴版",
  "吉他版",
  "串烧",
  "mashup",
];

function createHttpError(message, statusCode) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/([\u4e00-\u9fff\u3040-\u30ff])([a-z0-9])/g, "$1 $2")
    .replace(/([a-z0-9])([\u4e00-\u9fff\u3040-\u30ff])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

function compactText(value) {
  return normalizeText(value)
    .replace(/[^\w\u4e00-\u9fff\u3040-\u30ff]+/g, "")
    .replace(/_/g, "");
}

function cleanSearchTitle(title) {
  let s = String(title || "").normalize("NFKC").trim();
  s = s.replace(/^[『「【《“"'"]+|[』」】》”"'"]+$/g, "").trim();
  const strippedParen = s.replace(
    /\s*[\(\[（【](?:from |feat\.|ft\.|电影|电视|动画|tv|op|ed).*?[\)\]）】]\s*$/i,
    ""
  );
  if (strippedParen.trim()) s = strippedParen.trim();
  const strippedDashTag = s.replace(/\s*[-—–]\s*《.*?》.*$/, "");
  if (strippedDashTag.trim()) s = strippedDashTag.trim();
  return s.replace(/\s*[:;]-?\)+$/, "").trim();
}

function extractPrimaryArtist(artist) {
  return String(artist || "")
    .normalize("NFKC")
    .split(/[/,、&]/)
    .map((part) => part.trim())
    .filter(Boolean)[0] || "";
}

function extractArtistTokens(artist) {
  return String(artist || "")
    .normalize("NFKC")
    .split(/[/,、&]/)
    .map((part) => compactText(part.replace(/[『「【】《》()（）"']/g, "")))
    .filter((token) => token.length >= 1);
}

function bigramDice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) {
    return a.includes(b) || b.includes(a) ? 0.6 : 0;
  }
  const counts = new Map();
  for (let i = 0; i < a.length - 1; i += 1) {
    const gram = a.slice(i, i + 2);
    counts.set(gram, (counts.get(gram) || 0) + 1);
  }
  let matches = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const gram = b.slice(i, i + 2);
    const n = counts.get(gram) || 0;
    if (n > 0) {
      matches += 1;
      counts.set(gram, n - 1);
    }
  }
  return (2 * matches) / (a.length - 1 + (b.length - 1));
}

function hasVariantPenalty(candName, targetTitle) {
  const candNorm = normalizeText(candName);
  const targetNorm = normalizeText(targetTitle);
  for (const kw of VARIANT_KEYWORDS) {
    if (candNorm.includes(kw) && !targetNorm.includes(kw)) {
      return true;
    }
  }
  return false;
}

function getCache(key) {
  const entry = lruCache.get(key);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt) {
    lruCache.delete(key);
    return undefined;
  }
  // Refresh recency for LRU
  lruCache.delete(key);
  lruCache.set(key, entry);
  return entry.value;
}

function setCache(key, value, ttlMs) {
  if (lruCache.has(key)) {
    lruCache.delete(key);
  }
  lruCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  while (lruCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = lruCache.keys().next().value;
    if (oldestKey === undefined) break;
    lruCache.delete(oldestKey);
  }
}

async function fetchNeteaseJson(url) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Referer: NETEASE_REFERER,
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw createHttpError(`NetEase API returned HTTP ${res.status}`, 502);
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw createHttpError("NetEase API returned non-JSON payload", 502);
  }
}

async function fetchLyricsById(songId, matchedBySearch) {
  const url = `${NETEASE_LYRIC_ENDPOINT}?id=${encodeURIComponent(songId)}&lv=-1&tv=-1&rv=-1&yv=-1`;
  const data = await fetchNeteaseJson(url);

  const lrc = typeof data?.lrc?.lyric === "string" ? data.lrc.lyric : "";
  const yrc = typeof data?.yrc?.lyric === "string" ? data.yrc.lyric : "";
  const tlyric = typeof data?.tlyric?.lyric === "string" ? data.tlyric.lyric : "";
  const romalrc =
    typeof data?.romalrc?.lyric === "string" && data.romalrc.lyric
      ? data.romalrc.lyric
      : typeof data?.yromalrc?.lyric === "string"
        ? data.yromalrc.lyric
        : "";
  const ytlrc = typeof data?.ytlrc?.lyric === "string" ? data.ytlrc.lyric : "";
  const pureMusic = Boolean(data?.pureMusic);

  const hasContent = pureMusic || yrc.trim().length > 0 || lrc.trim().length > 0;
  if (!hasContent) {
    return null;
  }

  return {
    ok: true,
    source: "netease",
    matchedBySearch,
    matchedSongId: String(songId),
    pureMusic,
    lrc,
    yrc,
    tlyric,
    romalrc,
    ...(ytlrc ? { ytlrc } : {}),
  };
}

function scoreSearchCandidate(song, cleanedTitle, rawTitle, artist, durationMs) {
  const candName = String(song?.name || "");
  const candComp = compactText(candName);
  const targetComp = compactText(cleanedTitle);
  const rawComp = compactText(rawTitle);

  if (!candComp || (!targetComp && !rawComp)) {
    return { score: -1, titleScore: 0 };
  }

  const aliases = Array.isArray(song?.alias) ? song.alias.map((a) => compactText(a)).filter(Boolean) : [];

  let titleScore = 0;
  if ((targetComp && candComp === targetComp) || (rawComp && candComp === rawComp)) {
    titleScore = 55;
  } else if (aliases.some((al) => (targetComp && al === targetComp) || (rawComp && al === rawComp))) {
    titleScore = 48;
  } else if (
    targetComp.length >= 2 &&
    (candComp.includes(targetComp) || targetComp.includes(candComp))
  ) {
    const ratio = Math.min(candComp.length, targetComp.length) / Math.max(candComp.length, targetComp.length);
    titleScore = 30 + Math.round(ratio * 20);
  } else {
    const bestSim = Math.max(
      bigramDice(candComp, targetComp),
      rawComp ? bigramDice(candComp, rawComp) : 0,
      ...aliases.map((al) => bigramDice(al, targetComp))
    );
    if (bestSim >= 0.45) {
      titleScore = Math.round(bestSim * 44);
    }
  }

  if (titleScore < 22) {
    return { score: -1, titleScore };
  }

  let score = titleScore;

  if (hasVariantPenalty(candName, rawTitle)) {
    score -= 24;
  }

  const targetArtistTokens = extractArtistTokens(artist);
  const candArtistTokens = Array.isArray(song?.artists)
    ? song.artists.map((a) => compactText(a?.name || "")).filter(Boolean)
    : [];

  let artistMatched = false;
  if (targetArtistTokens.length > 0 && candArtistTokens.length > 0) {
    let bestArtistBonus = 0;
    for (const targetTok of targetArtistTokens) {
      for (const candTok of candArtistTokens) {
        if (candTok === targetTok) {
          bestArtistBonus = Math.max(bestArtistBonus, 30);
          artistMatched = true;
        } else if (
          Math.min(candTok.length, targetTok.length) >= 2 &&
          (candTok.includes(targetTok) || targetTok.includes(candTok))
        ) {
          bestArtistBonus = Math.max(bestArtistBonus, 20);
          artistMatched = true;
        }
      }
    }
    score += artistMatched ? bestArtistBonus : -6;
  }

  const candDurMs = Number(song?.duration || 0);
  if (durationMs > 0 && candDurMs > 0) {
    const diffSec = Math.abs(candDurMs - durationMs) / 1000;
    if (diffSec <= 3) score += 20;
    else if (diffSec <= 8) score += 14;
    else if (diffSec <= 15) score += 7;
    else if (diffSec <= 30) score += 0;
    else if (diffSec > 45) score -= 15;
  }

  return { score, titleScore, artistMatched };
}

async function searchNeteaseSongIds(title, artist, durationMs) {
  const cleanedTitle = cleanSearchTitle(title);
  const primaryArtist = extractPrimaryArtist(artist);
  const queries = Array.from(
    new Set(
      [
        primaryArtist ? `${cleanedTitle} ${primaryArtist}`.trim() : "",
        cleanedTitle,
        title.trim() !== cleanedTitle ? title.trim() : "",
      ].filter(Boolean)
    )
  );

  const seenIds = new Set();
  const candidates = [];

  for (const query of queries) {
    const url = `${NETEASE_SEARCH_ENDPOINT}?s=${encodeURIComponent(query)}&type=1&limit=6`;
    const data = await fetchNeteaseJson(url);
    const songs = data?.result?.songs;
    if (!Array.isArray(songs)) continue;

    for (const song of songs) {
      const songId = song?.id != null ? String(song.id) : "";
      if (!NETEASE_ID_RE.test(songId) || seenIds.has(songId)) continue;
      seenIds.add(songId);
      const scored = scoreSearchCandidate(song, cleanedTitle, title, artist, durationMs);
      if (scored.score >= 45) {
        candidates.push({ id: songId, score: scored.score });
      }
    }

    // Stop early if we already found a high-confidence match
    if (candidates.some((c) => c.score >= 80)) {
      break;
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, 2).map((c) => c.id);
}

/**
 * Fetch login-free lyrics from NetEase Cloud Music.
 * Priority 1: Direct NetEase song ID
 * Priority 2: NetEase public web search scored by title + artist + duration
 *
 * @param {{ id?: string, title?: string, artist?: string, durationMs?: number }} params
 */
export async function fetchNeteaseLyrics({ id = "", title = "", artist = "", durationMs = 0 } = {}) {
  const cleanId = String(id ?? "").trim();
  const cleanTitle = String(title ?? "").trim();
  const cleanArtist = String(artist ?? "").trim();
  const safeDurationMs = Number.isFinite(Number(durationMs)) ? Math.max(0, Math.round(Number(durationMs))) : 0;

  if (cleanId && !NETEASE_ID_RE.test(cleanId)) {
    throw createHttpError("Invalid NetEase song id", 400);
  }
  if (!cleanId && !cleanTitle) {
    throw createHttpError("Missing id or title", 400);
  }

  const cacheKey = [
    `id:${cleanId}`,
    `t:${normalizeText(cleanTitle)}`,
    `a:${normalizeText(cleanArtist)}`,
    `d:${Math.round(safeDurationMs / 1000)}`,
  ].join("|");

  const cached = getCache(cacheKey);
  if (cached) {
    return cached;
  }

  const existing = inFlight.get(cacheKey);
  if (existing) {
    return existing;
  }

  const work = (async () => {
    // Priority 1: Direct NetEase ID
    if (cleanId) {
      const direct = await fetchLyricsById(cleanId, false);
      if (direct) {
        setCache(cacheKey, direct, HIT_TTL_MS);
        return direct;
      }
    }

    // Priority 2: NetEase Public Search
    if (cleanTitle) {
      const matchedIds = await searchNeteaseSongIds(cleanTitle, cleanArtist, safeDurationMs);
      for (const candidateId of matchedIds) {
        if (candidateId === cleanId) continue;
        const found = await fetchLyricsById(candidateId, true);
        if (found) {
          setCache(cacheKey, found, HIT_TTL_MS);
          return found;
        }
      }
    }

    const miss = {
      ok: false,
      source: "netease",
      matchedBySearch: false,
      matchedSongId: cleanId,
      pureMusic: false,
      lrc: "",
      yrc: "",
      tlyric: "",
      romalrc: "",
    };
    setCache(cacheKey, miss, MISS_TTL_MS);
    return miss;
  })();

  inFlight.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlight.delete(cacheKey);
  }
}
