import { useEffect, useMemo, useRef, useState } from 'react';
import type { AudioRailMode } from './playerDetailTypes';

export interface AudioWaveRailProps {
  mode: AudioRailMode;
  isPlaying: boolean;
  trackId: string;
  daylight: boolean;
  accentRgb?: readonly [number, number, number];
}

interface HarmonicPartial {
  cycles: number;
  speed: number;
  phase: number;
  amplitude: number;
}

interface TrackWaveProfile {
  tempo: number;
  staticPhase: number;
  partials: readonly HarmonicPartial[];
  binWeights: readonly number[];
}

const BIN_COUNT = 64;
const REST_ENERGY = 0.1;
const SETTLE_EPSILON = 0.002;
// 14ms cap preserves full 60fps without dropping jittery 60Hz frames while throttling 120Hz displays.
const MIN_FRAME_INTERVAL_MS = 14;

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function createRng(seed: number): () => number {
  let state = seed || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildTrackProfile(trackId: string): TrackWaveProfile {
  const rng = createRng(hashString(trackId || 'musicarch-default'));
  const tempo = 1.6 + rng() * 0.9;
  const staticPhase = 2.4 + rng() * 9.6;

  const partials: HarmonicPartial[] = [
    {
      cycles: 1.5 + rng() * 1.4,
      speed: 0.75 + rng() * 0.45,
      phase: rng() * Math.PI * 2,
      amplitude: 0.44,
    },
    {
      cycles: 3.2 + rng() * 2.4,
      speed: -(1.1 + rng() * 0.65),
      phase: rng() * Math.PI * 2,
      amplitude: 0.28,
    },
    {
      cycles: 6.0 + rng() * 3.8,
      speed: 1.7 + rng() * 0.85,
      phase: rng() * Math.PI * 2,
      amplitude: 0.18,
    },
    {
      cycles: 11.0 + rng() * 5.2,
      speed: -(2.3 + rng() * 1.15),
      phase: rng() * Math.PI * 2,
      amplitude: 0.1,
    },
  ];

  // Smooth per-bin musical timbre curve unique to each trackId.
  const rawWeights: number[] = [];
  for (let i = 0; i < BIN_COUNT; i += 1) {
    rawWeights.push(0.68 + rng() * 0.56);
  }
  const binWeights: number[] = [];
  for (let i = 0; i < BIN_COUNT; i += 1) {
    const prev = rawWeights[Math.max(0, i - 1)];
    const curr = rawWeights[i];
    const next = rawWeights[Math.min(BIN_COUNT - 1, i + 1)];
    binWeights.push(prev * 0.25 + curr * 0.5 + next * 0.25);
  }

  return { tempo, staticPhase, partials, binWeights };
}

function adaptWaveRgb(
  accentRgb: readonly [number, number, number] | undefined,
  daylight: boolean
): readonly [number, number, number] {
  const [r, g, b] = accentRgb ?? (daylight ? [92, 102, 118] : [214, 218, 226]);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;

  if (!daylight && luminance < 0.48) {
    const lift = Math.min(0.68, (0.54 - luminance) / Math.max(0.12, 1 - luminance));
    return [
      Math.round(r + (255 - r) * lift),
      Math.round(g + (255 - g) * lift),
      Math.round(b + (255 - b) * lift),
    ];
  }

  if (daylight && luminance > 0.56) {
    const deepen = Math.min(0.62, (luminance - 0.44) / Math.max(0.12, luminance));
    return [
      Math.round(r * (1 - deepen)),
      Math.round(g * (1 - deepen)),
      Math.round(b * (1 - deepen)),
    ];
  }

  return [r, g, b];
}

function sampleWaveBins(
  profile: TrackWaveProfile,
  phase: number,
  energy: number,
  phaseOffset = 0
): number[] {
  const values = new Array<number>(BIN_COUNT);
  const tPhase = phase * profile.tempo + phaseOffset;
  const breath = 0.86 + 0.14 * Math.sin(tPhase * 0.62 + profile.partials[0].phase);

  for (let i = 0; i < BIN_COUNT; i += 1) {
    const u = i / (BIN_COUNT - 1);
    // Organic Hanning/sine edge taper so both ends fall cleanly to 0.
    const edgeEnvelope = Math.sin(u * Math.PI);

    let wave = 0;
    for (const partial of profile.partials) {
      const angle = u * Math.PI * 2 * partial.cycles + tPhase * partial.speed + partial.phase;
      wave += (0.5 + 0.5 * Math.sin(angle)) * partial.amplitude;
    }

    const sculpted = Math.pow(Math.max(0, Math.min(1, wave * profile.binWeights[i])), 1.18);
    const restingContour = 0.24 + 0.56 * sculpted;
    const dynamicLevel = (restingContour * breath) * energy;
    values[i] = Math.max(0, Math.min(1, dynamicLevel * edgeEnvelope));
  }

  return values;
}

function drawRoundedTopBar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width * 0.5, height * 0.5);
  ctx.beginPath();
  ctx.moveTo(x, y + height);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height);
  ctx.closePath();
  ctx.fill();
}

function traceSmoothCurve(
  ctx: CanvasRenderingContext2D,
  xs: readonly number[],
  ys: readonly number[],
  baseY: number,
  closeToBase: boolean
): void {
  if (xs.length < 2) return;
  ctx.beginPath();
  if (closeToBase) {
    ctx.moveTo(xs[0], baseY);
    ctx.lineTo(xs[0], ys[0]);
  } else {
    ctx.moveTo(xs[0], ys[0]);
  }

  for (let i = 1; i < xs.length - 1; i += 1) {
    const midX = (xs[i] + xs[i + 1]) * 0.5;
    const midY = (ys[i] + ys[i + 1]) * 0.5;
    ctx.quadraticCurveTo(xs[i], ys[i], midX, midY);
  }

  const last = xs.length - 1;
  ctx.lineTo(xs[last], ys[last]);

  if (closeToBase) {
    ctx.lineTo(xs[last], baseY);
    ctx.closePath();
  }
}

function drawWaveCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  mode: Exclude<AudioRailMode, 'off'>,
  profile: TrackWaveProfile,
  phase: number,
  energy: number,
  daylight: boolean,
  rgb: readonly [number, number, number]
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx || width <= 0 || height <= 0) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.max(1, Math.round(width * dpr));
  const pixelHeight = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  const [r, g, b] = rgb;
  const padTop = 3;
  const padBottom = 2;
  const baseY = height - padBottom;
  const usableHeight = Math.max(4, baseY - padTop);

  // Subtle baseline hairline with tapered edges.
  const railGrad = ctx.createLinearGradient(0, 0, width, 0);
  const hairlineAlpha = daylight ? 0.14 : 0.16;
  railGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0)`);
  railGrad.addColorStop(0.18, `rgba(${r}, ${g}, ${b}, ${hairlineAlpha})`);
  railGrad.addColorStop(0.82, `rgba(${r}, ${g}, ${b}, ${hairlineAlpha})`);
  railGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
  ctx.fillStyle = railGrad;
  ctx.fillRect(0, baseY - 0.5, width, 1);

  const bins = sampleWaveBins(profile, phase, energy);

  if (mode === 'bars') {
    const step = width / BIN_COUNT;
    const barWidth = Math.max(1.5, Math.min(4.5, step * 0.52));
    const offsetX = (step - barWidth) * 0.5;

    const barGrad = ctx.createLinearGradient(0, padTop, 0, baseY);
    if (daylight) {
      barGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.86)`);
      barGrad.addColorStop(0.65, `rgba(${r}, ${g}, ${b}, 0.52)`);
      barGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0.22)`);
    } else {
      barGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.92)`);
      barGrad.addColorStop(0.65, `rgba(${r}, ${g}, ${b}, 0.56)`);
      barGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0.24)`);
    }
    ctx.fillStyle = barGrad;

    for (let i = 0; i < BIN_COUNT; i += 1) {
      const value = bins[i];
      if (value < 0.008) continue;
      const barHeight = Math.max(1.5, value * usableHeight);
      const x = i * step + offsetX;
      const y = baseY - barHeight;
      drawRoundedTopBar(ctx, x, y, barWidth, barHeight, barWidth * 0.5);
    }
  } else {
    const xs = new Array<number>(BIN_COUNT);
    const ys = new Array<number>(BIN_COUNT);
    const echoYs = new Array<number>(BIN_COUNT);
    const echoBins = sampleWaveBins(profile, phase, energy * 0.72, 1.35);

    for (let i = 0; i < BIN_COUNT; i += 1) {
      const u = i / (BIN_COUNT - 1);
      xs[i] = u * width;
      ys[i] = baseY - bins[i] * usableHeight;
      echoYs[i] = baseY - echoBins[i] * usableHeight;
    }

    // Soft atmospheric echo ribbon behind the primary curve.
    const echoFill = ctx.createLinearGradient(0, padTop, 0, baseY);
    echoFill.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${daylight ? 0.14 : 0.18})`);
    echoFill.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0.01)`);
    traceSmoothCurve(ctx, xs, echoYs, baseY, true);
    ctx.fillStyle = echoFill;
    ctx.fill();

    // Primary Monet quadratic Bezier filled wave.
    const fillGrad = ctx.createLinearGradient(0, padTop, 0, baseY);
    fillGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${daylight ? 0.28 : 0.36})`);
    fillGrad.addColorStop(0.7, `rgba(${r}, ${g}, ${b}, ${daylight ? 0.1 : 0.14})`);
    fillGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0.01)`);
    traceSmoothCurve(ctx, xs, ys, baseY, true);
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // Luminous tapered crest stroke.
    const strokeGrad = ctx.createLinearGradient(0, 0, width, 0);
    const crestAlpha = daylight ? 0.78 : 0.88;
    strokeGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0)`);
    strokeGrad.addColorStop(0.14, `rgba(${r}, ${g}, ${b}, ${crestAlpha * 0.75})`);
    strokeGrad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${crestAlpha})`);
    strokeGrad.addColorStop(0.86, `rgba(${r}, ${g}, ${b}, ${crestAlpha * 0.75})`);
    strokeGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);

    traceSmoothCurve(ctx, xs, ys, baseY, false);
    ctx.strokeStyle = strokeGrad;
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  ctx.restore();
}

function getPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function AudioWaveRail({
  mode,
  isPlaying,
  trackId,
  daylight,
  accentRgb,
}: AudioWaveRailProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(getPrefersReducedMotion);
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  const profile = useMemo(() => buildTrackProfile(trackId), [trackId]);
  const resolvedRgb = useMemo(
    () => adaptWaveRgb(accentRgb, daylight),
    [accentRgb?.[0], accentRgb?.[1], accentRgb?.[2], daylight]
  );

  const animStateRef = useRef<{ energy: number; phase: number }>({
    energy: isPlaying ? 0.45 : REST_ENERGY,
    phase: profile.staticPhase,
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
    setReducedMotion(query.matches);
    query.addEventListener('change', onChange);
    return () => {
      query.removeEventListener('change', onChange);
    };
  }, []);

  useEffect(() => {
    if (mode === 'off') return;
    const container = containerRef.current;
    if (!container) return;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      const nextWidth = Math.round(rect.width);
      const nextHeight = Math.round(rect.height);
      setSize((prev) =>
        prev.width === nextWidth && prev.height === nextHeight
          ? prev
          : { width: nextWidth, height: nextHeight }
      );
    };

    updateSize();

    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(updateSize);
      observer.observe(container);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, [mode]);

  useEffect(() => {
    if (mode === 'off') return;
    const canvas = canvasRef.current;
    if (!canvas || size.width <= 0 || size.height <= 0) return;

    if (reducedMotion) {
      const staticEnergy = isPlaying ? 0.58 : REST_ENERGY;
      animStateRef.current.energy = staticEnergy;
      drawWaveCanvas(
        canvas,
        size.width,
        size.height,
        mode,
        profile,
        profile.staticPhase,
        staticEnergy,
        daylight,
        resolvedRgb
      );
      return;
    }

    let rafId = 0;
    let lastTimestamp = performance.now();
    let lastDrawTimestamp = lastTimestamp;

    // Immediately render current state so layout/theme/mode changes never flash blank.
    drawWaveCanvas(
      canvas,
      size.width,
      size.height,
      mode,
      profile,
      animStateRef.current.phase,
      animStateRef.current.energy,
      daylight,
      resolvedRgb
    );

    const needsMotion =
      isPlaying || Math.abs(animStateRef.current.energy - REST_ENERGY) >= SETTLE_EPSILON;
    if (!needsMotion) {
      return;
    }

    const step = (now: number) => {
      const elapsedSinceDraw = now - lastDrawTimestamp;
      if (elapsedSinceDraw < MIN_FRAME_INTERVAL_MS) {
        rafId = window.requestAnimationFrame(step);
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTimestamp) / 1000));
      lastTimestamp = now;
      lastDrawTimestamp = now;

      const targetEnergy = isPlaying ? 1 : REST_ENERGY;
      const responseRate = isPlaying ? 4.6 : 3.2;
      const state = animStateRef.current;
      state.energy += (targetEnergy - state.energy) * (1 - Math.exp(-responseRate * dt));
      state.phase += dt * (0.28 + 0.92 * state.energy);

      const settledAtRest = !isPlaying && Math.abs(state.energy - REST_ENERGY) < SETTLE_EPSILON;
      if (settledAtRest) {
        state.energy = REST_ENERGY;
      }

      drawWaveCanvas(
        canvas,
        size.width,
        size.height,
        mode,
        profile,
        state.phase,
        state.energy,
        daylight,
        resolvedRgb
      );

      if (settledAtRest) {
        rafId = 0;
        return;
      }

      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [mode, isPlaying, profile, daylight, resolvedRgb, reducedMotion, size.width, size.height]);

  if (mode === 'off') {
    return null;
  }

  return (
    <div
      ref={containerRef}
      className="monet-wave-rail"
      data-wave-mode={mode}
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="monet-wave-rail-canvas" />
    </div>
  );
}
