export const WALL_REFLOW_SPRING = { type: 'spring', stiffness: 300, damping: 34 } as const;
export const WALL_REFLOW_CONTROLS_REVEAL = { delayMs: 140, durationMs: 240, risePx: 12 } as const;

const CURVE_STEP_MS = 4;

export type WallReflowCurve = {
  durationMs: number;
  css: string;
  ease: (progress: number) => number;
};

/**
 * Analytical critically-adjacent damped harmonic oscillator response matching
 * WALL_REFLOW_SPRING (stiffness = 300, damping = 34, mass = 1 -> zeta = 0.9815).
 */
function sampleUnderdampedSpring(tSec: number, stiffness: number, damping: number): { pos: number; vel: number } {
  const w0 = Math.sqrt(stiffness);
  const zeta = damping / (2 * w0);
  if (tSec <= 0) return { pos: 0, vel: 0 };

  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const ratio = zeta / Math.sqrt(1 - zeta * zeta);
    const exp = Math.exp(-zeta * w0 * tSec);
    const cos = Math.cos(wd * tSec);
    const sin = Math.sin(wd * tSec);
    const pos = 1 - exp * (cos + ratio * sin);
    const vel = exp * ((zeta * w0 * (cos + ratio * sin)) + (wd * sin - ratio * wd * cos));
    return { pos, vel };
  }

  const exp = Math.exp(-w0 * tSec);
  const pos = 1 - exp * (1 + w0 * tSec);
  const vel = w0 * w0 * tSec * exp;
  return { pos, vel };
}

export function wallReflowSettleMs(distance: number): number {
  const span = Math.max(Math.abs(distance), 1);
  const { stiffness, damping } = WALL_REFLOW_SPRING;
  for (let ms = 120; ms <= 1500; ms += 4) {
    const { pos, vel } = sampleUnderdampedSpring(ms / 1000, stiffness, damping);
    if (Math.abs(1 - pos) * span <= 0.5 && Math.abs(vel) * span <= 2) {
      return ms;
    }
  }
  return 520;
}

const curveCache = new Map<number, WallReflowCurve>();

export function createWallReflowCurve(distance: number): WallReflowCurve {
  const span = Math.max(Math.round(Math.abs(distance)), 1);
  const cached = curveCache.get(span);
  if (cached) return cached;

  const durationMs = wallReflowSettleMs(span);
  const count = Math.max(Math.round(durationMs / CURVE_STEP_MS), 2) + 1;
  const points = Array.from({ length: count }, (_, index) => {
    if (index === 0) return 0;
    if (index === count - 1) return 1;
    const tSec = ((durationMs * index) / (count - 1)) / 1000;
    const val = sampleUnderdampedSpring(tSec, WALL_REFLOW_SPRING.stiffness, WALL_REFLOW_SPRING.damping).pos;
    return Math.round(val * 1e5) / 1e5;
  });

  const ease = (progress: number) => {
    if (progress <= 0) return points[0];
    if (progress >= 1) return 1;
    const position = progress * (count - 1);
    const index = Math.floor(position);
    const from = points[index];
    return from + (points[index + 1] - from) * (position - index);
  };

  const curve = { durationMs, css: `linear(${points.join(', ')})`, ease };
  curveCache.set(span, curve);
  return curve;
}
