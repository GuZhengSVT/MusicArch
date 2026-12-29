import type { EndpointPreference, ServiceRouteKind } from '../types/music';

const STORAGE_ENDPOINT_PREF_KEY = 'musicarch.player.endpointPref';
const SESSION_PROBE_CACHE_KEY = 'musicarch.player.endpointProbe.v1';

const PROBE_CACHE_TTL_MS = 10 * 60 * 1000;
const DIRECT_PROBE_TIMEOUT_MS = 2800;
const CF_PROBE_TIMEOUT_MS = 3500;
/** Short-circuit if the direct endpoint responds within this threshold. */
const DOMESTIC_FAST_THRESHOLD_MS = 160;
/** Max extra wait for Cloudflare health check when direct VPS latency indicates an overseas visitor (>160ms). */
const OVERSEAS_CF_GRACE_MS = 900;

export interface PlaybackEndpointSelection {
  url: string;
  route: ServiceRouteKind;
  directUrl: string;
  cfUrl: string;
  hasDualEndpoints: boolean;
  preference: EndpointPreference;
}

interface ProbeCacheRecord {
  key: string;
  winner: 'direct' | 'cf';
  expiresAt: number;
}

interface ProbeOutcome {
  ok: boolean;
  latencyMs: number;
}

type EndpointListener = () => void;

const listeners = new Set<EndpointListener>();
let activeAutoWinner: 'direct' | 'cf' | null = null;
let probeInFlight: Promise<PlaybackEndpointSelection> | null = null;

function cleanUrl(raw: string | null | undefined): string {
  return (raw || '').trim().replace(/\/+$/, '');
}

function safeLocalGet(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeLocalSet(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage errors
  }
}

function safeSessionGet(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSessionSet(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(key, value);
    }
  } catch {
    // ignore storage errors
  }
}

function emitEndpointChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function getEnvEndpoints(): { cfUrl: string; directUrl: string } {
  if (import.meta.env.MODE !== 'library') return { cfUrl: '', directUrl: '' };
  const cfUrl = cleanUrl(import.meta.env.VITE_PLAYBACK_SERVICE_URL);
  const directUrl = cleanUrl(import.meta.env.VITE_PLAYBACK_DIRECT_URL);
  return {
    cfUrl,
    directUrl: directUrl && directUrl !== cfUrl ? directUrl : '',
  };
}

export function getEndpointPreference(): EndpointPreference {
  const raw = safeLocalGet(STORAGE_ENDPOINT_PREF_KEY);
  if (raw === 'direct' || raw === 'cf' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

function readCachedProbeWinner(cacheKey: string): 'direct' | 'cf' | null {
  const raw = safeSessionGet(SESSION_PROBE_CACHE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ProbeCacheRecord>;
    if (
      parsed &&
      parsed.key === cacheKey &&
      (parsed.winner === 'direct' || parsed.winner === 'cf') &&
      typeof parsed.expiresAt === 'number' &&
      Date.now() < parsed.expiresAt
    ) {
      return parsed.winner;
    }
  } catch {
    // ignore invalid cache
  }
  return null;
}

function writeCachedProbeWinner(cacheKey: string, winner: 'direct' | 'cf'): void {
  const payload: ProbeCacheRecord = {
    key: cacheKey,
    winner,
    expiresAt: Date.now() + PROBE_CACHE_TTL_MS,
  };
  safeSessionSet(SESSION_PROBE_CACHE_KEY, JSON.stringify(payload));
}

export function getPlaybackEndpointSelection(): PlaybackEndpointSelection {
  const { cfUrl, directUrl } = getEnvEndpoints();
  const hasDualEndpoints = Boolean(cfUrl && directUrl);
  const preference = getEndpointPreference();
  if (!hasDualEndpoints) {
    if (cfUrl) {
      return { url: cfUrl, route: 'cf', directUrl, cfUrl, hasDualEndpoints: false, preference };
    }
    if (directUrl) {
      return { url: directUrl, route: 'direct', directUrl, cfUrl, hasDualEndpoints: false, preference };
    }
    return { url: '', route: 'none', directUrl: '', cfUrl: '', hasDualEndpoints: false, preference };
  }

  if (preference === 'direct') {
    return { url: directUrl, route: 'direct', directUrl, cfUrl, hasDualEndpoints: true, preference };
  }
  if (preference === 'cf') {
    return { url: cfUrl, route: 'cf', directUrl, cfUrl, hasDualEndpoints: true, preference };
  }

  const cacheKey = `${directUrl}|${cfUrl}`;
  const winner = activeAutoWinner ?? readCachedProbeWinner(cacheKey);
  if (winner === 'direct') {
    return { url: directUrl, route: 'direct', directUrl, cfUrl, hasDualEndpoints: true, preference };
  }
  if (winner === 'cf') {
    return { url: cfUrl, route: 'cf', directUrl, cfUrl, hasDualEndpoints: true, preference };
  }

  // Before the initial probe completes, default to directUrl if available so domestic users start fast
  return { url: directUrl, route: 'direct', directUrl, cfUrl, hasDualEndpoints: true, preference };
}

export function resolveServiceRouteLabel(route: ServiceRouteKind): string {
  switch (route) {
    case 'direct':
      return '直连服务';
    case 'cf':
      return 'Cloudflare 边缘';
    case 'custom':
      return '自定义服务';
    default:
      return '未配置';
  }
}

export function resolveServiceRouteShortLabel(route: ServiceRouteKind): string {
  switch (route) {
    case 'direct':
      return '直连';
    case 'cf':
      return 'CF';
    case 'custom':
      return '自定义';
    default:
      return '';
  }
}

export function getAlternateEndpoint(currentUrl: string): { url: string; route: 'direct' | 'cf' } | null {
  const { cfUrl, directUrl } = getEnvEndpoints();
  if (!cfUrl || !directUrl) return null;

  const clean = cleanUrl(currentUrl);
  if (clean === directUrl) {
    return { url: cfUrl, route: 'cf' };
  }
  if (clean === cfUrl) {
    return { url: directUrl, route: 'direct' };
  }
  return null;
}

export function markEndpointFailed(failedUrl: string): PlaybackEndpointSelection {
  const alt = getAlternateEndpoint(failedUrl);
  if (alt) {
    const { cfUrl, directUrl } = getEnvEndpoints();
    activeAutoWinner = alt.route;
    writeCachedProbeWinner(`${directUrl}|${cfUrl}`, alt.route);
    emitEndpointChange();
  }
  return getPlaybackEndpointSelection();
}

export function setEndpointPreference(pref: EndpointPreference): PlaybackEndpointSelection {
  safeLocalSet(STORAGE_ENDPOINT_PREF_KEY, pref);
  if (pref === 'auto') {
    activeAutoWinner = null;
    try {
      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem(SESSION_PROBE_CACHE_KEY);
      }
    } catch {
      // ignore
    }
    emitEndpointChange();
    void ensureOptimalPlaybackEndpoint(true);
  } else {
    emitEndpointChange();
  }
  return getPlaybackEndpointSelection();
}

export function subscribeEndpointChanges(listener: EndpointListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function probeHealth(baseUrl: string, timeoutMs: number): Promise<ProbeOutcome> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  try {
    const res = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, latencyMs: Infinity };
    }
    const body = (await res.json()) as { ok?: boolean };
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return { ok: body?.ok === true, latencyMs: Math.max(0, t1 - t0) };
  } catch {
    return { ok: false, latencyMs: Infinity };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function runDualEndpointRace(directUrl: string, cfUrl: string): Promise<'direct' | 'cf' | null> {
  const directPromise = probeHealth(directUrl, DIRECT_PROBE_TIMEOUT_MS);
  const cfPromise = probeHealth(cfUrl, CF_PROBE_TIMEOUT_MS);

  return new Promise<'direct' | 'cf' | null>((resolve) => {
    let settled = false;
    let directRes: ProbeOutcome | null = null;
    let cfRes: ProbeOutcome | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (winner: 'direct' | 'cf' | null) => {
      if (settled) return;
      settled = true;
      if (graceTimer !== null) {
        globalThis.clearTimeout(graceTimer);
        graceTimer = null;
      }
      resolve(winner);
    };

    const decideWhenBothReady = () => {
      if (!directRes || !cfRes) return;
      if (directRes.ok && !cfRes.ok) {
        finish('direct');
        return;
      }
      if (!directRes.ok && cfRes.ok) {
        finish('cf');
        return;
      }
      if (!directRes.ok && !cfRes.ok) {
        finish(null);
        return;
      }
      // Both healthy:
      // Prefer a fast direct response.
      if (directRes.latencyMs <= DOMESTIC_FAST_THRESHOLD_MS) {
        finish('direct');
        return;
      }
      // Prefer the edge cache for similar latency on slower links.
      if (cfRes.latencyMs <= directRes.latencyMs + 450 && cfRes.latencyMs <= 1200) {
        finish('cf');
        return;
      }
      finish('direct');
    };

    void directPromise.then((res) => {
      directRes = res;
      if (settled) return;
      // Do not wait for the edge probe if the direct route is fast.
      if (res.ok && res.latencyMs <= DOMESTIC_FAST_THRESHOLD_MS) {
        finish('direct');
        return;
      }
      if (cfRes) {
        decideWhenBothReady();
        return;
      }
      if (res.ok) {
        // Direct succeeded at >160ms (likely overseas or slower domestic line): wait briefly for CF to compete.
        graceTimer = globalThis.setTimeout(() => {
          if (!settled) finish('direct');
        }, OVERSEAS_CF_GRACE_MS);
      }
    });

    void cfPromise.then((res) => {
      cfRes = res;
      if (settled) return;
      if (directRes) {
        decideWhenBothReady();
        return;
      }
      if (res.ok) {
        // CF answered before direct: give domestic direct a short 220ms window to beat the 160ms bar.
        graceTimer = globalThis.setTimeout(() => {
          if (!settled) finish('cf');
        }, 220);
      }
    });
  });
}

export async function ensureOptimalPlaybackEndpoint(forceReprobe = false): Promise<PlaybackEndpointSelection> {
  const current = getPlaybackEndpointSelection();
  if (!current.hasDualEndpoints || current.preference !== 'auto') {
    return current;
  }

  const cacheKey = `${current.directUrl}|${current.cfUrl}`;
  if (!forceReprobe) {
    const cached = activeAutoWinner ?? readCachedProbeWinner(cacheKey);
    if (cached) {
      activeAutoWinner = cached;
      return getPlaybackEndpointSelection();
    }
  }

  if (probeInFlight) {
    return probeInFlight;
  }

  probeInFlight = runDualEndpointRace(current.directUrl, current.cfUrl)
    .then((winner) => {
      if (winner) {
        const changed = activeAutoWinner !== winner;
        activeAutoWinner = winner;
        writeCachedProbeWinner(cacheKey, winner);
        if (changed) emitEndpointChange();
      }
      return getPlaybackEndpointSelection();
    })
    .finally(() => {
      probeInFlight = null;
    });

  return probeInFlight;
}

/** Kick off non-blocking background route detection as soon as the app boots. */
export function warmPlaybackEndpointProbe(): void {
  if (typeof window === 'undefined') return;
  const current = getPlaybackEndpointSelection();
  if (current.hasDualEndpoints && current.preference === 'auto') {
    void ensureOptimalPlaybackEndpoint(false);
  }
}
