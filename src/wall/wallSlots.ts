import {
  BLOCK_COLS,
  BLOCK_ROWS,
  SLOTS_PER_BLOCK,
  getBlockReflow,
  getBlockTemplate,
  type BlockSlot,
} from './blockTemplates';

export type WallMetrics = { cellSize: number; gap: number };
export type Bounds = { left: number; right: number; top: number; bottom: number };

export const BRAVAIS_METRICS: WallMetrics = { cellSize: 128, gap: 8 };
export const BRAVAIS_OVERSCAN = 420;
export const BRAVAIS_NARROW_VIEWPORT_PX = 900;

export type WallSlot = {
  key: string;
  column: number;
  row: number;
  slotIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  area: number;
};

export const getPitch = (metrics: WallMetrics = BRAVAIS_METRICS) => metrics.cellSize + metrics.gap;

export const getBravaisScale = (viewportWidth: number) =>
  viewportWidth < 640 ? 0.52 : viewportWidth < 1100 ? 0.64 : 0.76;

export const wallSlotKey = (column: number, row: number, slotIndex: number) => `${column},${row},${slotIndex}`;

export const parseWallSlotKey = (key: string) => {
  const parts = key.split(',').map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) return null;
  return { column: parts[0], row: parts[1], slotIndex: parts[2] };
};

export const getBlockSize = (metrics: WallMetrics = BRAVAIS_METRICS) => {
  const pitch = getPitch(metrics);
  return { width: BLOCK_COLS * pitch, height: BLOCK_ROWS * pitch };
};

const toWallSlot = (
  column: number,
  row: number,
  slotIndex: number,
  rect: BlockSlot,
  metrics: WallMetrics
): WallSlot => {
  const pitch = getPitch(metrics);
  const x = column * BLOCK_COLS * pitch + rect.x * pitch;
  const y = row * BLOCK_ROWS * pitch + rect.y * pitch;
  const width = rect.cols * pitch - metrics.gap;
  const height = rect.rows * pitch - metrics.gap;
  return {
    key: wallSlotKey(column, row, slotIndex),
    column,
    row,
    slotIndex,
    x,
    y,
    width,
    height,
    centerX: x + width / 2,
    centerY: y + height / 2,
    area: rect.cols * rect.rows,
  };
};

export const getBlockSlots = (
  column: number,
  row: number,
  metrics: WallMetrics = BRAVAIS_METRICS
): WallSlot[] => getBlockTemplate(column, row).map((rect, slotIndex) => toWallSlot(column, row, slotIndex, rect, metrics));

export const getWallSlot = (
  column: number,
  row: number,
  slotIndex: number,
  metrics: WallMetrics = BRAVAIS_METRICS
): WallSlot | null => {
  if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= SLOTS_PER_BLOCK) return null;
  return toWallSlot(column, row, slotIndex, getBlockTemplate(column, row)[slotIndex], metrics);
};

export const overlaps = (a: Bounds, b: Bounds): boolean =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

export const collectWallSlots = (
  bounds: Bounds,
  metrics: WallMetrics = BRAVAIS_METRICS,
  limit = 160
): WallSlot[] => {
  const block = getBlockSize(metrics);
  const result: WallSlot[] = [];
  const fromColumn = Math.floor(bounds.left / block.width);
  const toColumn = Math.floor(bounds.right / block.width);
  const fromRow = Math.floor(bounds.top / block.height);
  const toRow = Math.floor(bounds.bottom / block.height);

  for (let row = fromRow; row <= toRow; row += 1) {
    for (let column = fromColumn; column <= toColumn; column += 1) {
      for (const slot of getBlockSlots(column, row, metrics)) {
        const slotBounds = {
          left: slot.x,
          right: slot.x + slot.width,
          top: slot.y,
          bottom: slot.y + slot.height,
        };
        if (!overlaps(slotBounds, bounds)) continue;
        result.push(slot);
        if (result.length >= limit) return result;
      }
    }
  }
  return result;
};

export const layoutFocusedBlock = (
  column: number,
  row: number,
  focusedSlot: number,
  metrics: WallMetrics = BRAVAIS_METRICS
): WallSlot[] | null => {
  const reflow = getBlockReflow(column, row, focusedSlot);
  if (!reflow) return null;
  return reflow.map((rect, slotIndex) => toWallSlot(column, row, slotIndex, rect, metrics));
};

/**
 * Deterministic cyclic assignment of track indices onto infinite Bravais grid blocks.
 * Uses block column/row + slotIndex with prime stride mixing so adjacent blocks show varied tracks.
 */
export const slotTrackIndex = (column: number, row: number, slotIndex: number, count: number): number => {
  if (count <= 0) return -1;
  const blockOrder = row * 7 + column * 13;
  const linear = blockOrder * SLOTS_PER_BLOCK + slotIndex;
  return ((linear % count) + count) % count;
};
