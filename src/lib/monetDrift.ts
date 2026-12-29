import { useEffect, useState, type RefObject } from 'react';

const LOOP_DURATION_MS = 220_000;
const SAMPLE_COUNT = 120;
const BASE_TRAVEL_PERCENT = 3.2;
const BASE_SCALE_RANGE = 0.044;
const EDGE_SAFETY_MARGIN = 0.012;

export interface MonetDriftTrack {
  keyframes: Keyframe[];
  durationMs: number;
}

const trackCache = new Map<string, MonetDriftTrack>();

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function hashPeriodic(index: number, period: number, seed: number): number {
  const wrapped = ((index % period) + period) % period;
  let h = (wrapped + Math.imul(seed, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h = (h ^ (h >>> 16)) >>> 0;
  return (h / 0xffffffff) * 2 - 1;
}

function periodicValueNoise(phase: number, period: number, seed: number): number {
  const scaled = phase * period;
  const i0 = Math.floor(scaled);
  const f = smoothstep(scaled - i0);
  const v0 = hashPeriodic(i0, period, seed);
  const v1 = hashPeriodic(i0 + 1, period, seed);
  return v0 + (v1 - v0) * f;
}

/**
 * Seamless 2-octave periodic fractal Brownian motion over phase in [0, 1].
 * Because both octave periods are integers, phase = 0 and phase = 1 share the
 * exact same value and derivative.
 */
function periodicFbm2(phase: number, basePeriod: number, seed: number): number {
  const oct1 = periodicValueNoise(phase, basePeriod, seed);
  const oct2 = periodicValueNoise(phase, basePeriod * 2, seed + 17) * 0.5;
  return (oct1 + oct2) / 1.5;
}

function normalizeSigned(values: readonly number[]): number[] {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const span = max - min;
  if (span < 1e-6) return values.map(() => 0);
  return values.map((value) => ((value - min) / span) * 2 - 1);
}

function normalizeUnit(values: readonly number[]): number[] {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const span = max - min;
  if (span < 1e-6) return values.map(() => 0.5);
  return values.map((value) => (value - min) / span);
}

/**
 * Builds a seamless ~220s organic drift keyframe track using 2-octave periodic
 * value noise across distinct seeds for X, Y, and scale.
 * Normalized strictly to travel budgets with guaranteed edge coverage:
 * `minScale = 1 + (travelPercent / 100) * 2 + 0.012`.
 */
export function buildMonetDriftTrack(strength = 1): MonetDriftTrack {
  const clampedStrength = Math.max(0, Math.min(2, Number.isFinite(strength) ? strength : 1));
  const cacheKey = clampedStrength.toFixed(3);
  const cached = trackCache.get(cacheKey);
  if (cached) return cached;

  const travelPercent = BASE_TRAVEL_PERCENT * clampedStrength;
  const minScale = 1 + (travelPercent / 100) * 2 + EDGE_SAFETY_MARGIN;
  const scaleRange = BASE_SCALE_RANGE * clampedStrength;

  if (clampedStrength <= 0.001) {
    const restTransform = `translate3d(0%, 0%, 0) scale(${minScale.toFixed(4)})`;
    const staticTrack: MonetDriftTrack = {
      keyframes: [
        { offset: 0, transform: restTransform },
        { offset: 1, transform: restTransform },
      ],
      durationMs: LOOP_DURATION_MS,
    };
    trackCache.set(cacheKey, staticTrack);
    return staticTrack;
  }

  const rawX: number[] = [];
  const rawY: number[] = [];
  const rawScale: number[] = [];

  for (let i = 0; i < SAMPLE_COUNT; i += 1) {
    const phase = i / SAMPLE_COUNT;
    rawX.push(periodicFbm2(phase, 5, 101));
    rawY.push(periodicFbm2(phase, 7, 211));
    rawScale.push(periodicFbm2(phase, 4, 307));
  }

  const normX = normalizeSigned(rawX);
  const normY = normalizeSigned(rawY);
  const normScale = normalizeUnit(rawScale);

  const keyframes: Keyframe[] = [];
  for (let i = 0; i <= SAMPLE_COUNT; i += 1) {
    const idx = i % SAMPLE_COUNT;
    const tx = normX[idx] * travelPercent;
    const ty = normY[idx] * travelPercent;
    const scale = minScale + normScale[idx] * scaleRange;
    keyframes.push({
      offset: i / SAMPLE_COUNT,
      transform: `translate3d(${tx.toFixed(3)}%, ${ty.toFixed(3)}%, 0) scale(${scale.toFixed(4)})`,
    });
  }

  const track: MonetDriftTrack = {
    keyframes,
    durationMs: LOOP_DURATION_MS,
  };
  trackCache.set(cacheKey, track);
  return track;
}

function getPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Applies the seamless Monet fBm drift track via the Web Animations API.
 * Automatically skips animation under `prefers-reduced-motion: reduce` and
 * cleanly cancels on unmount or toggle.
 */
export function useMonetDrift(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  strength = 1
): void {
  const [reducedMotion, setReducedMotion] = useState<boolean>(getPrefersReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const handleChange = (event: MediaQueryListEvent) => {
      setReducedMotion(event.matches);
    };
    setReducedMotion(query.matches);
    query.addEventListener('change', handleChange);
    return () => {
      query.removeEventListener('change', handleChange);
    };
  }, []);

  useEffect(() => {
    const element = ref.current;
    if (!element || !enabled || reducedMotion || strength <= 0) {
      return;
    }
    if (typeof element.animate !== 'function') {
      return;
    }

    const track = buildMonetDriftTrack(strength);
    const animation = element.animate(track.keyframes, {
      duration: track.durationMs,
      iterations: Infinity,
      easing: 'linear',
    });

    return () => {
      animation.cancel();
    };
  }, [ref, enabled, reducedMotion, strength]);
}
