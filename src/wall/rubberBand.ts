export const INERTIA_FRICTION = 0.92;
export const CLICK_DRAG_SLOP_PX = 10;
export const TOUCH_STRAY_CLICK_MS = 400;
export const TOUCH_TAP_SLOP_PX = 10;
export const RUBBER_BAND_RESISTANCE = 0.35;

export function clampRange(value: number, min: number, max: number): number {
  if (min > max) return (min + max) / 2;
  return Math.max(min, Math.min(max, value));
}

export function rubberBandOffset(
  value: number,
  min: number,
  max: number,
  resistance: number = RUBBER_BAND_RESISTANCE
): number {
  if (value < min) {
    return min - (min - value) * resistance;
  }
  if (value > max) {
    return max + (value - max) * resistance;
  }
  return value;
}
