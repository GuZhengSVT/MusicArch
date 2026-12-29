/**
 * Stateless Bilibili fallback search, DASH audio proxy, and NetEase lyrics proxy for MusicArch.
 *
 * Capabilities:
 * - GET /health      -> readiness & capability metadata
 * - GET /resolve     -> same-recording Bilibili fallback search using public title/artist/durationMs
 * - GET|HEAD /bili-audio -> login-free Bilibili DASH pure-audio (audio/mp4) Range proxy with Referer injection
 * - GET /lyrics      -> login-free NetEase Cloud Music lyrics (YRC/LRC/tlyric/romalrc) with search fallback
 *
 * Holds zero personal tokens, cookies, or private NeriPlayer backup permissions.
 */

import { fetchNeteaseLyrics, NETEASE_ID_RE } from "./lyrics.mjs";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const MIN_ACCEPT_SCORE = 82;
const BVID_RE = /^BV[0-9A-Za-z]{10}$/;
const CID_RE = /^\d+$/;
const RANGE_RE = /^bytes=\d*-\d*$/;
const QUALITY_PREFERENCE_HIGH = [30280, 30232, 30216];
const QUALITY_PREFERENCE_BALANCED = [30232, 30216, 30280];
const ALLOWED_AUDIO_HOST_SUFFIXES = [".bilivideo.com", ".bilivideo.cn", ".hdslb.com", ".akamaized.net"];

const COOKIE_CACHE_TTL_MS = 10 * 60 * 1000;
const AUDIO_CACHE_TTL_MS = 5 * 60 * 1000;
const UPSTREAM_HEADER_TIMEOUT_MS = 6_000;
const LOCALHOST_ORIGIN_RE = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

let cachedAnonCookies = { value: "", expiresAt: 0 };
let anonCookiesInFlight = null;
const dashAudioCache = new Map();
const dashAudioInFlight = new Map();

const NEG_PHRASES = [
  "music festival",
  "first take",
  "tiny desk",
  "music box",
  "off vocal",
  "vocaloid",
  "sped up",
  "dj 版",
  "ai 翻",
  "ai 版",
  "百万豪装",
  "百万级录音棚",
  "录音棚大声听",
  "黑胶试听",
  "柏林之声",
  "人声分离",
  "阿卡贝拉",
  "吉他谱",
  "贝斯谱",
  "架子鼓",
  "音乐节",
  "演唱会",
  "音乐会",
  "场外版",
  "男声版",
  "女声版",
  "唱 k",
  "ニコカラ",
];

const NEG_CJK = [
  "现场", "巡演", "直拍", "饭拍", "歌切", "跨年", "晚会", "综艺",
  "翻唱", "翻奏", "弹唱", "吉他版", "钢琴版", "钢琴", "尤克里里",
  "指弹", "古筝", "二胡", "唢呐", "小提琴", "大提琴", "鼓谱", "琴谱",
  "简谱", "五线谱", "编配", "伴奏", "纯音乐", "消音", "混音", "串烧",
  "重录", "重制", "翻自", "译改", "填翻", "填词", "开箱", "反应",
  "乐评", "解说", "解读", "解析", "韵脚", "教学", "教程", "试听",
  "磁带机", "录音笔", "扬声器", "光遇", "客单",
];

const NEG_ASCII = [
  "live", "fancam", "unplugged", "cover", "piano", "guitar", "ukulele",
  "violin", "cello", "drum", "drums", "bass", "instrumental", "karaoke",
  "ktv", "acapella", "remix", "dj", "mashup", "nightcore", "slowed",
  "reverb", "8d", "unboxing", "reaction", "vlog", "mad", "amv", "demo",
];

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
  return normalizeText(value).replace(/[^\w\u4e00-\u9fff\u3040-\u30ff]+/g, "").replace(/_/g, "");
}

function cleanTitle(title) {
  let s = String(title || "").normalize("NFKC").trim();
  s = s.replace(/^[『「【《]+|[』」】》]+$/g, "").trim();
  const stripped = s.replace(/\s*[\(\[（【](?:from |feat\.|ft\.|电影|电视|动画).*?[\)\]）】]\s*$/i, "");
  if (stripped.trim()) s = stripped.trim();
  return s.replace(/\s*[:;]-?\)+$/, "").trim();
}

function hasAsciiWord(haystack, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`).test(haystack);
}

function hasNegativeSignal(candText, songTitle, songArtist, allowCompilation) {
  const candNorm = normalizeText(candText);
  const origNorm = normalizeText(`${songTitle} ${songArtist}`);
  for (const p of NEG_PHRASES) {
    if (candNorm.includes(p) && !origNorm.includes(p)) return p;
  }
  for (const k of NEG_CJK) {
    if (candNorm.includes(k) && !origNorm.includes(k)) return k;
  }
  for (const w of NEG_ASCII) {
    if (hasAsciiWord(candNorm, w) && !hasAsciiWord(origNorm, w)) return w;
  }
  if (!allowCompilation) {
    for (const h of ["合集", "串烧", "歌单", "精选集", "100首"]) {
      if (candNorm.includes(h) && !origNorm.includes(h)) return h;
    }
  }
  return null;
}

function parseDurSec(val) {
  if (typeof val === "number") return Math.max(0, Math.floor(val));
  const parts = String(val || "").split(":").map((n) => parseInt(n, 10)).filter((n) => !Number.isNaN(n));
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

async function getAnonCookies() {
  const now = Date.now();
  if (now < cachedAnonCookies.expiresAt) {
    return cachedAnonCookies.value;
  }
  if (anonCookiesInFlight) {
    return anonCookiesInFlight;
  }
  anonCookiesInFlight = (async () => {
    try {
      const spi = await biliJson("https://api.bilibili.com/x/frontend/finger/spi");
      const d = spi?.data || {};
      const cookie = d.b_3 || d.b_4 ? `buvid3=${d.b_3 || ""}; buvid4=${d.b_4 || ""}` : "";
      cachedAnonCookies = { value: cookie, expiresAt: Date.now() + COOKIE_CACHE_TTL_MS };
      return cookie;
    } catch {
      cachedAnonCookies = { value: "", expiresAt: Date.now() + 60_000 };
      return "";
    } finally {
      anonCookiesInFlight = null;
    }
  })();
  return anonCookiesInFlight;
}

async function biliJson(url, cookieHdr, referer = "https://www.bilibili.com/", signal) {
  const headers = { "User-Agent": UA, Referer: referer };
  if (cookieHdr) headers.Cookie = cookieHdr;
  const timeoutSignal = AbortSignal.timeout(8_000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const res = await fetch(url, { headers, signal: combinedSignal });
  if (!res.ok || !res.headers.get("Content-Type")?.includes("json")) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`Bilibili ${new URL(url).pathname} returned HTTP ${res.status} without a usable JSON response`);
  }
  return res.json();
}

function isDynamicCorsOrigin(env) {
  if (env?.ALLOW_LOCALHOST === "true") return true;
  const allowed = env?.ALLOWED_ORIGIN || "*";
  return allowed === "*";
}

function resolveAllowOrigin(env, origin) {
  if (env?.ALLOW_LOCALHOST === "true" && origin && LOCALHOST_ORIGIN_RE.test(origin)) {
    return origin;
  }
  const allowed = env?.ALLOWED_ORIGIN || "*";
  if (allowed === "*") return origin || "*";
  return origin === allowed ? origin : allowed;
}

function baseCorsHeaders(env, origin) {
  const headers = {
    "Access-Control-Allow-Origin": resolveAllowOrigin(env, origin),
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range, Content-Type",
    "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
  };
  if (isDynamicCorsOrigin(env)) {
    headers.Vary = "Origin";
  }
  return headers;
}

function jsonHeaders(env, origin, cacheControl = "public, max-age=1800") {
  return {
    ...baseCorsHeaders(env, origin),
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": cacheControl,
  };
}

function jsonResponse(payload, status, env, origin, cacheControl) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: jsonHeaders(env, origin, cacheControl),
  });
}

function isAllowedAudioCdnUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ""));
    if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_AUDIO_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) || host === suffix.slice(1));
  } catch {
    return false;
  }
}

function scoreAudioCdnHost(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    // Deprioritize PCDN nodes that frequently throttle or reset server connections
    if (host.includes(".mcdn.") || host.includes("szbdyd") || host.includes("pcdn")) return 3;
    if (host.startsWith("upos-sz-mirror")) return 0;
    if (host.startsWith("upos-sz-estg") || host.startsWith("upos-")) return 1;
    return 2;
  } catch {
    return 9;
  }
}

function rankDashAudioStreams(audios, quality = "high") {
  const pref = quality === "balanced" ? QUALITY_PREFERENCE_BALANCED : QUALITY_PREFERENCE_HIGH;
  return [...audios].sort((a, b) => {
    const idxA = pref.indexOf(Number(a?.id));
    const idxB = pref.indexOf(Number(b?.id));
    const rankA = idxA === -1 ? pref.length : idxA;
    const rankB = idxB === -1 ? pref.length : idxB;
    if (rankA !== rankB) return rankA - rankB;
    return Number(b?.bandwidth || 0) - Number(a?.bandwidth || 0);
  });
}

async function resolveDashAudioUrlsUncached(bvid, cidInput, quality, signal) {
  let cid = cidInput ? String(cidInput) : "";
  const cookieHdr = await getAnonCookies();

  if (!cid) {
    const view = await biliJson(
      `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`,
      cookieHdr,
      `https://www.bilibili.com/video/${encodeURIComponent(bvid)}`,
      signal
    );
    const data = view?.data;
    if (view?.code !== 0 || !data || data.state !== 0 || !Array.isArray(data.pages) || !data.pages.length) {
      throw new Error("Video unavailable for login-free playback");
    }
    const rights = data.rights || {};
    if (rights.pay || rights.ugc_pay || rights.arc_pay || rights.movie) {
      throw new Error("Video requires paid access");
    }
    cid = String(data.pages[0].cid);
  }

  const playUrl = `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&qn=64&fnval=16&fnver=0&fourk=0`;
  const playRes = await biliJson(
    playUrl,
    cookieHdr,
    `https://www.bilibili.com/video/${encodeURIComponent(bvid)}`,
    signal
  );
  if (playRes?.code !== 0 || playRes?.data?.is_preview) {
    throw new Error(`Bilibili playurl failed (code=${playRes?.code ?? "unknown"})`);
  }

  const audios = playRes?.data?.dash?.audio;
  if (!Array.isArray(audios) || !audios.length) {
    throw new Error("No login-free DASH audio streams returned");
  }

  const sorted = rankDashAudioStreams(audios, quality);
  const candidateUrls = [];
  const seen = new Set();
  for (const stream of sorted) {
    const urls = [
      stream?.baseUrl,
      stream?.base_url,
      ...(Array.isArray(stream?.backupUrl) ? stream.backupUrl : []),
      ...(Array.isArray(stream?.backup_url) ? stream.backup_url : []),
    ]
      .filter((raw) => raw && isAllowedAudioCdnUrl(raw))
      .sort((a, b) => scoreAudioCdnHost(a) - scoreAudioCdnHost(b));

    for (const raw of urls) {
      if (!seen.has(raw)) {
        seen.add(raw);
        candidateUrls.push(raw);
      }
    }
  }

  if (!candidateUrls.length) {
    throw new Error("No allowlisted Bilibili audio CDN URLs found");
  }

  return { cid, urls: candidateUrls };
}

async function resolveDashAudioUrls(bvid, cidInput, quality = "high", forceRefresh = false, signal) {
  const cacheKey = `${bvid}:${cidInput ? String(cidInput) : "auto"}:${quality}`;
  const now = Date.now();
  const cached = dashAudioCache.get(cacheKey);
  if (!forceRefresh && cached && now < cached.expiresAt) {
    return cached.urls;
  }

  if (!forceRefresh) {
    const pending = dashAudioInFlight.get(cacheKey);
    if (pending) return pending;
  }

  const promise = resolveDashAudioUrlsUncached(bvid, cidInput, quality, signal)
    .then(({ cid, urls }) => {
      if (dashAudioCache.size > 240) {
        const oldestKey = dashAudioCache.keys().next().value;
        if (oldestKey) dashAudioCache.delete(oldestKey);
      }
      const entry = { urls, expiresAt: Date.now() + AUDIO_CACHE_TTL_MS };
      dashAudioCache.set(cacheKey, entry);
      if (cid) {
        dashAudioCache.set(`${bvid}:${cid}:${quality}`, entry);
      }
      return urls;
    })
    .finally(() => {
      if (dashAudioInFlight.get(cacheKey) === promise) {
        dashAudioInFlight.delete(cacheKey);
      }
    });

  dashAudioInFlight.set(cacheKey, promise);
  return promise;
}

async function fetchWithHeaderTimeout(url, reqHeaders, clientSignal) {
  const attemptCtrl = new AbortController();
  const onClientAbort = () => attemptCtrl.abort(clientSignal?.reason || new Error("Client disconnected"));
  if (clientSignal) {
    if (clientSignal.aborted) {
      throw clientSignal.reason || new Error("Client disconnected");
    }
    clientSignal.addEventListener("abort", onClientAbort, { once: true });
  }

  let timedOut = false;
  const headerTimer = setTimeout(() => {
    timedOut = true;
    attemptCtrl.abort(new Error("Upstream header timeout"));
  }, UPSTREAM_HEADER_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      headers: reqHeaders,
      redirect: "manual",
      signal: attemptCtrl.signal,
    });
    // Clear header timeout as soon as response headers arrive so long audio streams are never killed mid-flight.
    clearTimeout(headerTimer);
    if (clientSignal && res.body) {
      // Detach listener once body finishes/cancels is handled naturally when client disconnects.
    } else if (clientSignal) {
      clientSignal.removeEventListener("abort", onClientAbort);
    }
    return res;
  } catch (err) {
    clearTimeout(headerTimer);
    if (clientSignal) {
      clientSignal.removeEventListener("abort", onClientAbort);
    }
    if (timedOut) {
      const timeoutErr = new Error("Upstream CDN header timeout");
      timeoutErr.isHeaderTimeout = true;
      throw timeoutErr;
    }
    throw err;
  }
}

async function fetchUpstreamAudio(urls, rangeHeader, isHead, clientSignal) {
  let lastStatus = 502;
  for (const targetUrl of urls) {
    if (clientSignal?.aborted) {
      throw clientSignal.reason || new Error("Client disconnected");
    }
    const reqHeaders = {
      "User-Agent": UA,
      Referer: "https://www.bilibili.com/",
      Origin: "https://www.bilibili.com",
    };
    if (rangeHeader) {
      reqHeaders.Range = rangeHeader;
    } else if (isHead) {
      reqHeaders.Range = "bytes=0-0";
    }

    let url = targetUrl;
    for (let attempt = 0; attempt < 4 && isAllowedAudioCdnUrl(url); attempt += 1) {
      let upstream;
      try {
        upstream = await fetchWithHeaderTimeout(url, reqHeaders, clientSignal);
      } catch (err) {
        if (clientSignal?.aborted) throw err;
        lastStatus = err?.isHeaderTimeout ? 504 : 502;
        break;
      }

      if (upstream.ok) return upstream;

      lastStatus = upstream.status;
      const location = upstream.headers.get("Location");
      await upstream.body?.cancel().catch(() => undefined);
      if (!location || upstream.status < 300 || upstream.status >= 400) break;
      url = new URL(location, url).href;
    }
  }
  return { ok: false, status: lastStatus };
}

async function handleBiliAudio(request, env, origin, url) {
  const bvid = (url.searchParams.get("bvid") || "").trim();
  const cidParam = (url.searchParams.get("cid") || "").trim();
  const qualityParam = (url.searchParams.get("quality") || "").trim().toLowerCase();

  if (!BVID_RE.test(bvid)) {
    return jsonResponse({ ok: false, error: "Invalid bvid" }, 400, env, origin, "no-store");
  }
  if (cidParam && !CID_RE.test(cidParam)) {
    return jsonResponse({ ok: false, error: "Invalid cid" }, 400, env, origin, "no-store");
  }
  if (qualityParam && qualityParam !== "high" && qualityParam !== "balanced") {
    return jsonResponse({ ok: false, error: "Invalid quality" }, 400, env, origin, "no-store");
  }

  const quality = qualityParam === "balanced" ? "balanced" : "high";
  const rawRange = (request.headers.get("Range") || "").trim();
  const rangeHeader = rawRange && RANGE_RE.test(rawRange) ? rawRange : "";
  const isHead = request.method === "HEAD";
  const clientSignal = request.signal;

  try {
    let urls = await resolveDashAudioUrls(bvid, cidParam, quality, false, clientSignal);
    let upstream = await fetchUpstreamAudio(urls, rangeHeader, isHead, clientSignal);

    // If cached signed CDN URLs expired, refresh once
    if (!upstream || ("ok" in upstream && !upstream.ok && upstream.status >= 400 && upstream.status !== 504)) {
      urls = await resolveDashAudioUrls(bvid, cidParam, quality, true, clientSignal);
      upstream = await fetchUpstreamAudio(urls, rangeHeader, isHead, clientSignal);
    }

    if (!upstream || ("ok" in upstream && !upstream.ok && !(upstream instanceof Response))) {
      return jsonResponse(
        { ok: false, error: `Upstream audio CDN error (${upstream?.status || 502})` },
        upstream?.status === 504 ? 504 : 502,
        env,
        origin,
        "no-store"
      );
    }

    const respHeaders = new Headers(baseCorsHeaders(env, origin));
    // Force audio/mp4 so browsers always decode bilivideo DASH audio in <audio>
    respHeaders.set("Content-Type", "audio/mp4");
    respHeaders.set("Accept-Ranges", "bytes");
    // Public cacheable stream so Cloudflare Edge can cache & serve 206 Range slices for overseas visitors
    respHeaders.set("Cache-Control", "public, max-age=1800, s-maxage=86400, stale-while-revalidate=3600");

    const contentRange = upstream.headers.get("Content-Range");
    const contentLength = upstream.headers.get("Content-Length");
    if (contentRange) respHeaders.set("Content-Range", contentRange);
    if (contentLength && !isHead) respHeaders.set("Content-Length", contentLength);

    if (isHead) {
      try {
        await upstream.body?.cancel();
      } catch {
        // ignore cancel error
      }
      if (contentRange) {
        const total = contentRange.split("/")[1];
        if (total && /^\d+$/.test(total)) {
          respHeaders.set("Content-Length", total);
        }
      }
      return new Response(null, { status: 200, headers: respHeaders });
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: respHeaders,
    });
  } catch (err) {
    if (clientSignal?.aborted) {
      throw err;
    }
    return jsonResponse(
      { ok: false, error: err?.message || "Bilibili audio proxy failed" },
      502,
      env,
      origin,
      "no-store"
    );
  }
}

async function handleResolve(env, origin, url) {
  const title = (url.searchParams.get("title") || "").trim();
  const artist = (url.searchParams.get("artist") || "").trim();
  const durationMs = Math.max(0, parseInt(url.searchParams.get("durationMs") || "0", 10) || 0);

  if (!title) {
    return jsonResponse({ ok: false, error: "Missing title" }, 400, env, origin, "no-store");
  }

  try {
    const cookieHdr = await getAnonCookies();
    const ct = cleanTitle(title);
    const primaryArtist = artist.split(/[/,、&]/)[0].trim();
    const queries = Array.from(
      new Set([`${ct} ${primaryArtist} 无损`.trim(), `${ct} ${primaryArtist}`.trim(), ct].filter(Boolean))
    );

    const durFilter = durationMs > 0 && durationMs < 600000 ? 1 : 0;
    const seen = new Set();
    const rawItems = [];

    for (const q of queries) {
      const qs = new URLSearchParams({ search_type: "video", keyword: q, page: "1", duration: String(durFilter) });
      const sr = await biliJson(
        `https://api.bilibili.com/x/web-interface/search/type?${qs.toString()}`,
        cookieHdr,
        "https://search.bilibili.com/"
      );
      const list = sr?.data?.result || [];
      for (const it of list) {
        if (it.type === "video" && it.bvid && !seen.has(it.bvid)) {
          seen.add(it.bvid);
          rawItems.push(it);
        }
      }
      if (rawItems.length >= 10) break;
    }

    const compTarget = compactText(ct);
    const artistToks = artist
      .split(/[/,、&]/)
      .map((s) => normalizeText(s.replace(/[『「【】《》()（）"']/g, "")))
      .filter((s) => s.length >= 2);
    const candidates = [];

    for (const it of rawItems.slice(0, 8)) {
      const vTitle = String(it.title || "").replace(/<[^>]+>/g, "");
      if (hasNegativeSignal(vTitle, title, artist, false)) continue;
      const candSec = parseDurSec(it.duration);
      const expectedSec = durationMs / 1000;
      if (expectedSec > 0 && candSec > 0 && Math.abs(candSec - expectedSec) > Math.max(15, expectedSec * 0.12)) {
        continue;
      }
      if (compTarget.length >= 2 && !compactText(vTitle).includes(compTarget)) continue;

      const view = await biliJson(
        `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(it.bvid)}`,
        cookieHdr
      );
      const data = view?.data;
      if (!data || data.state !== 0 || !Array.isArray(data.pages) || !data.pages.length) continue;
      const rights = data.rights || {};
      if (rights.pay || rights.ugc_pay || rights.arc_pay || rights.movie) continue;

      const pg = data.pages[0];
      const meta = normalizeText(`${data.title} ${data.owner?.name || ""}`);
      if (artistToks.length && !artistToks.some((t) => meta.includes(t))) continue;

      const playRes = await biliJson(
        `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(it.bvid)}&cid=${pg.cid}&qn=16&fnval=1&platform=html5`,
        cookieHdr,
        "https://player.bilibili.com/"
      );
      if (playRes?.code !== 0 || !playRes?.data?.durl?.length || playRes?.data?.is_preview) continue;

      const diff = expectedSec > 0 ? Math.abs((pg.duration || candSec) - expectedSec) : 0;
      const score = 85 + (diff <= 5 ? 25 : diff <= 12 ? 15 : 0);
      if (score < MIN_ACCEPT_SCORE) continue;

      candidates.push({
        bvid: it.bvid,
        aid: data.aid,
        cid: pg.cid,
        page: pg.page || 1,
        part: pg.part || data.title,
        title: data.title,
        durationSec: pg.duration || candSec,
        uploader: data.owner?.name || "",
        score,
        isMv: /\bmv\b|official video/i.test(data.title),
      });
      if (candidates.length >= 3) break;
    }

    candidates.sort((a, b) => b.score - a.score);
    return jsonResponse(
      { ok: true, candidates },
      200,
      env,
      origin,
      "public, max-age=1800, s-maxage=21600"
    );
  } catch (err) {
    return jsonResponse({ ok: false, error: err?.message || "Resolve failed" }, 500, env, origin, "no-store");
  }
}

async function handleLyrics(env, origin, url) {
  const id = (url.searchParams.get("id") || "").trim();
  const title = (url.searchParams.get("title") || "").trim();
  const artist = (url.searchParams.get("artist") || "").trim();
  const durationMs = Math.max(0, parseInt(url.searchParams.get("durationMs") || "0", 10) || 0);

  if (id && !NETEASE_ID_RE.test(id)) {
    return jsonResponse({ ok: false, error: "Invalid id" }, 400, env, origin, "no-store");
  }
  if (!id && !title) {
    return jsonResponse({ ok: false, error: "Missing id or title" }, 400, env, origin, "no-store");
  }

  try {
    const result = await fetchNeteaseLyrics({ id, title, artist, durationMs });
    return jsonResponse(
      result,
      200,
      env,
      origin,
      result.ok
        ? "public, max-age=3600, s-maxage=86400"
        : "public, max-age=120, s-maxage=300"
    );
  } catch (err) {
    const status = err?.statusCode === 400 ? 400 : 502;
    return jsonResponse(
      { ok: false, error: err?.message || "Lyrics lookup failed" },
      status,
      env,
      origin,
      "no-store"
    );
  }
}

export async function handlePlaybackRequest(request, env) {
  const origin = request.headers.get("Origin") || "";

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: baseCorsHeaders(env, origin) });
  }

  const url = new URL(request.url);
  if (url.pathname === "/health") {
    return jsonResponse(
      { ok: true, service: "musicarch-playback-service", capabilities: ["resolve", "bili-audio", "lyrics"] },
      200,
      env,
      origin,
      "no-store"
    );
  }

  if (url.pathname === "/lyrics") {
    if (request.method !== "GET") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405, env, origin, "no-store");
    }
    return handleLyrics(env, origin, url);
  }

  if (url.pathname === "/bili-audio") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405, env, origin, "no-store");
    }
    return handleBiliAudio(request, env, origin, url);
  }

  if (url.pathname === "/resolve") {
    if (request.method !== "GET") {
      return jsonResponse({ ok: false, error: "Method not allowed" }, 405, env, origin, "no-store");
    }
    return handleResolve(env, origin, url);
  }

  return jsonResponse({ ok: false, error: "Not found" }, 404, env, origin, "no-store");
}
