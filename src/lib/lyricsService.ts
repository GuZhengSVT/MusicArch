import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatalogTrack } from '../types/music';
import type { ParsedLyrics, TrackLyricsState } from './lyricsTypes';
import {
  parseLrcLyrics,
  parseNeteaseLyricsPayload,
  type NeteaseLyricsApiPayload,
} from './lyricsParser';
import {
  ensureOptimalPlaybackEndpoint,
  getAlternateEndpoint,
  markEndpointFailed,
} from './playbackEndpoints';

const HIT_CACHE_TTL_MS = 30 * 60 * 1000;
const MISS_CACHE_TTL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 12_000;
const LRCLIB_DURATION_TOLERANCE_SEC = 12;
const NETEASE_ID_RE = /^\d{1,15}$/;

interface LyricsCacheEntry {
  lyrics: ParsedLyrics | null;
  expiresAt: number;
}

interface InFlightEntry {
  promise: Promise<ParsedLyrics | null>;
  controller: AbortController;
  waiters: number;
}

interface LrclibRecord {
  id?: number;
  trackName?: string;
  artistName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

const trackLyricsCache = new Map<string, LyricsCacheEntry>();
const inFlightRequests = new Map<string, InFlightEntry>();

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === 'AbortError'
    : err instanceof Error && err.name === 'AbortError';
}

function createAbortError(): Error {
  const err = new Error('Lyrics request aborted');
  err.name = 'AbortError';
  return err;
}

function getCachedEntry(trackId: string): LyricsCacheEntry | undefined {
  const entry = trackLyricsCache.get(trackId);
  if (!entry) return undefined;
  if (Date.now() >= entry.expiresAt) {
    trackLyricsCache.delete(trackId);
    return undefined;
  }
  return entry;
}

function setCachedEntry(trackId: string, lyrics: ParsedLyrics | null): void {
  const ttl = lyrics !== null ? HIT_CACHE_TTL_MS : MISS_CACHE_TTL_MS;
  trackLyricsCache.set(trackId, {
    lyrics,
    expiresAt: Date.now() + ttl,
  });
}

export function clearTrackLyricsCache(trackId?: string): void {
  if (trackId) {
    trackLyricsCache.delete(trackId);
    const active = inFlightRequests.get(trackId);
    if (active) {
      inFlightRequests.delete(trackId);
    }
  } else {
    trackLyricsCache.clear();
    inFlightRequests.clear();
  }
}

function cleanQueryTitle(title: string): string {
  let s = title.normalize('NFKC').trim();
  s = s.replace(/^[『「【《“"'"]+|[』」】》”"'"]+$/g, '').trim();
  const stripped = s.replace(
    /\s*[\(\[（【](?:from |feat\.|ft\.|电影|电视|动画).*?[\)\]）】]\s*$/i,
    ''
  );
  if (stripped.trim()) s = stripped.trim();
  return s;
}

function primaryArtistName(artist: string): string {
  return (
    artist
      .normalize('NFKC')
      .split(/[/,、&]/)
      .map((s) => s.trim())
      .filter(Boolean)[0] ?? ''
  );
}

async function fetchJsonWithTimeout<T>(
  url: string,
  signal: AbortSignal
): Promise<{ status: number; ok: boolean; data: T | null }> {
  const timeoutController = new AbortController();
  const timer = globalThis.setTimeout(() => timeoutController.abort(), REQUEST_TIMEOUT_MS);
  const onParentAbort = () => timeoutController.abort();
  signal.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(url, { signal: timeoutController.signal });
    if (!res.ok) {
      return { status: res.status, ok: false, data: null };
    }
    const data = (await res.json()) as T;
    return { status: res.status, ok: true, data };
  } catch (err) {
    if (signal.aborted) {
      throw createAbortError();
    }
    throw err;
  } finally {
    globalThis.clearTimeout(timer);
    signal.removeEventListener('abort', onParentAbort);
  }
}

function parseLrclibRecord(record: LrclibRecord | null): ParsedLyrics | null {
  if (!record || typeof record !== 'object') return null;

  if (record.instrumental === true) {
    return {
      source: 'lrclib',
      hasWordSync: false,
      isSynced: false,
      pureMusic: true,
      hasTranslation: false,
      hasRomanization: false,
      lines: [],
    };
  }

  const synced = typeof record.syncedLyrics === 'string' ? record.syncedLyrics : '';
  const plain = typeof record.plainLyrics === 'string' ? record.plainLyrics : '';
  if (!synced.trim() && !plain.trim()) return null;

  return parseLrcLyrics(synced, {
    source: 'lrclib',
    plainFallback: plain,
  });
}

async function fetchFromNeteaseEndpoint(
  endpointUrl: string,
  signal: AbortSignal
): Promise<{ answered: boolean; parsed: ParsedLyrics | null }> {
  const res = await fetchJsonWithTimeout<NeteaseLyricsApiPayload>(endpointUrl, signal);
  if (!res.ok || !res.data) {
    return { answered: false, parsed: null };
  }
  const parsed = parseNeteaseLyricsPayload(res.data);
  return { answered: true, parsed };
}

async function fetchFromLrclib(
  track: CatalogTrack,
  signal: AbortSignal
): Promise<{ answered: boolean; parsed: ParsedLyrics | null }> {
  const title = cleanQueryTitle(track.title);
  const artist = primaryArtistName(track.artist);
  if (!title) {
    return { answered: true, parsed: null };
  }

  const expectedSec = track.durationMs > 0 ? Math.round(track.durationMs / 1000) : 0;
  let answered = false;

  // Step 1: exact /api/get
  if (artist) {
    const getQs = new URLSearchParams({
      track_name: title,
      artist_name: artist,
    });
    if (expectedSec > 0) {
      getQs.set('duration', String(expectedSec));
    }
    try {
      const getRes = await fetchJsonWithTimeout<LrclibRecord>(
        `https://lrclib.net/api/get?${getQs.toString()}`,
        signal
      );
      if (getRes.status === 200 || getRes.status === 404) {
        answered = true;
      }
      if (getRes.ok && getRes.data) {
        const parsed = parseLrclibRecord(getRes.data);
        if (parsed) return { answered: true, parsed };
      }
    } catch (err) {
      if (isAbortError(err)) throw err;
    }
  }

  // Step 2: /api/search picking closest duration within 12s
  const searchQs = new URLSearchParams({ track_name: title });
  if (artist) {
    searchQs.set('artist_name', artist);
  }
  try {
    const searchRes = await fetchJsonWithTimeout<LrclibRecord[]>(
      `https://lrclib.net/api/search?${searchQs.toString()}`,
      signal
    );
    if (searchRes.status === 200 || searchRes.status === 404) {
      answered = true;
    }
    if (searchRes.ok && Array.isArray(searchRes.data) && searchRes.data.length > 0) {
      let best: LrclibRecord | null = null;
      let bestScore = -Infinity;

      for (const item of searchRes.data) {
        const hasSynced = typeof item.syncedLyrics === 'string' && item.syncedLyrics.trim().length > 0;
        const hasPlain = typeof item.plainLyrics === 'string' && item.plainLyrics.trim().length > 0;
        if (!hasSynced && !hasPlain && item.instrumental !== true) continue;

        const itemDur = typeof item.duration === 'number' && Number.isFinite(item.duration) ? item.duration : 0;
        const diff = expectedSec > 0 && itemDur > 0 ? Math.abs(itemDur - expectedSec) : 0;
        if (expectedSec > 0 && itemDur > 0 && diff > LRCLIB_DURATION_TOLERANCE_SEC) {
          continue;
        }

        const score = (hasSynced ? 100 : 20) - diff * 3;
        if (score > bestScore) {
          bestScore = score;
          best = item;
        }
      }

      if (best) {
        const parsed = parseLrclibRecord(best);
        if (parsed) return { answered: true, parsed };
      }
    }
  } catch (err) {
    if (isAbortError(err)) throw err;
  }

  return { answered, parsed: null };
}

async function runWaterfall(
  track: CatalogTrack,
  serviceUrl: string,
  signal: AbortSignal
): Promise<ParsedLyrics | null> {
  const qs = new URLSearchParams();
  if (track.source === 'netease' && NETEASE_ID_RE.test(track.sourceId)) {
    qs.set('id', track.sourceId);
  }
  if (track.title.trim()) {
    qs.set('title', track.title.trim());
  }
  if (track.artist.trim()) {
    qs.set('artist', track.artist.trim());
  }
  if (track.durationMs > 0) {
    qs.set('durationMs', String(Math.round(track.durationMs)));
  }

  let cleanServiceUrl = serviceUrl.trim().replace(/\/+$/, '');
  const queryString = qs.toString();

  if (cleanServiceUrl && queryString) {
    const optimal = await ensureOptimalPlaybackEndpoint();
    if (signal.aborted) throw createAbortError();
    if (optimal.url && optimal.hasDualEndpoints) {
      cleanServiceUrl = optimal.url;
    }
  }

  let anyTierAnswered = false;
  let lastError: unknown = null;

  // Tier 1: NetEase via playback-service (with automatic dual-endpoint failover)
  if (cleanServiceUrl && queryString) {
    const tryUrls = [cleanServiceUrl];
    const alt = getAlternateEndpoint(cleanServiceUrl);
    if (alt) tryUrls.push(alt.url);

    for (let i = 0; i < tryUrls.length; i += 1) {
      const candidateBase = tryUrls[i];
      try {
        const tier1 = await fetchFromNeteaseEndpoint(
          `${candidateBase}/lyrics?${queryString}`,
          signal
        );
        if (tier1.answered) {
          anyTierAnswered = true;
          if (tier1.parsed) {
            return tier1.parsed;
          }
          break;
        }
        if (i === 0 && alt) {
          markEndpointFailed(candidateBase);
        }
      } catch (err) {
        if (isAbortError(err)) throw err;
        lastError = err;
        if (i === 0 && alt) {
          markEndpointFailed(candidateBase);
        }
      }
    }
  }

  // Public fallback — LRCLIB
  try {
    const tier3 = await fetchFromLrclib(track, signal);
    if (tier3.answered) {
      anyTierAnswered = true;
    }
    if (tier3.parsed) {
      return tier3.parsed;
    }
  } catch (err) {
    if (isAbortError(err)) throw err;
    lastError = err;
  }

  if (!anyTierAnswered && lastError) {
    throw lastError instanceof Error ? lastError : new Error('歌词服务暂时不可用');
  }

  return null;
}

function awaitWithSignal(
  entry: InFlightEntry,
  trackId: string,
  signal?: AbortSignal
): Promise<ParsedLyrics | null> {
  if (!signal) {
    return entry.promise;
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }

  entry.waiters += 1;

  return new Promise<ParsedLyrics | null>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      entry.waiters = Math.max(0, entry.waiters - 1);
    };

    const onAbort = () => {
      cleanup();
      if (entry.waiters === 0) {
        if (inFlightRequests.get(trackId) === entry) {
          inFlightRequests.delete(trackId);
        }
        entry.controller.abort();
      }
      reject(createAbortError());
    };

    signal.addEventListener('abort', onAbort, { once: true });

    entry.promise.then(
      (value) => {
        if (settled) return;
        cleanup();
        resolve(value);
      },
      (err) => {
        if (settled) return;
        cleanup();
        reject(err);
      }
    );
  });
}

export async function fetchTrackLyrics(
  track: CatalogTrack,
  serviceUrl: string,
  signal?: AbortSignal
): Promise<ParsedLyrics | null> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  if (track.source === 'demo') return null;
  const cached = getCachedEntry(track.id);
  if (cached) {
    return cached.lyrics;
  }

  let entry = inFlightRequests.get(track.id);
  if (!entry) {
    const controller = new AbortController();
    const promise = runWaterfall(track, serviceUrl, controller.signal)
      .then((result) => {
        setCachedEntry(track.id, result);
        return result;
      })
      .finally(() => {
        if (inFlightRequests.get(track.id)?.controller === controller) {
          inFlightRequests.delete(track.id);
        }
      });

    entry = { promise, controller, waiters: 0 };
    inFlightRequests.set(track.id, entry);
  }

  return awaitWithSignal(entry, track.id, signal);
}

const IDLE_STATE: TrackLyricsState = {
  status: 'idle',
  lyrics: null,
  errorMessage: null,
};

export function useTrackLyrics(
  track: CatalogTrack | null,
  serviceUrl: string
): TrackLyricsState & { retry: () => void } {
  const [state, setState] = useState<TrackLyricsState>(IDLE_STATE);
  const [retryNonce, setRetryNonce] = useState(0);
  const trackRef = useRef<CatalogTrack | null>(track);
  trackRef.current = track;

  const trackId = track?.id ?? null;

  const retry = useCallback(() => {
    const current = trackRef.current;
    if (current) {
      clearTrackLyricsCache(current.id);
      setRetryNonce((n) => n + 1);
    }
  }, []);

  useEffect(() => {
    const current = trackRef.current;
    if (!trackId || !current) {
      setState(IDLE_STATE);
      return;
    }

    const cached = getCachedEntry(trackId);
    if (cached) {
      setState(
        cached.lyrics
          ? { status: 'ready', lyrics: cached.lyrics, errorMessage: null }
          : { status: 'empty', lyrics: null, errorMessage: null }
      );
      return;
    }

    setState({ status: 'loading', lyrics: null, errorMessage: null });

    const controller = new AbortController();
    let active = true;

    fetchTrackLyrics(current, serviceUrl, controller.signal)
      .then((parsed) => {
        if (!active || controller.signal.aborted) return;
        if (parsed) {
          setState({ status: 'ready', lyrics: parsed, errorMessage: null });
        } else {
          setState({ status: 'empty', lyrics: null, errorMessage: null });
        }
      })
      .catch((err) => {
        if (!active || controller.signal.aborted || isAbortError(err)) return;
        setState({
          status: 'error',
          lyrics: null,
          errorMessage: err instanceof Error ? err.message : '歌词加载失败',
        });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [trackId, serviceUrl, retryNonce]);

  return {
    ...state,
    retry,
  };
}
