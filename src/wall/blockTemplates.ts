import { BLOCK_REFLOWS } from './blockReflows';

export type BlockSlot = { x: number; y: number; cols: number; rows: number };

export const BLOCK_COLS = 12;
export const BLOCK_ROWS = 8;
export const SLOTS_PER_BLOCK = 12;
export const EXPANSION_SPAN = { cols: 6, rows: 6 };

const TEMPLATES: BlockSlot[][] = [
  // 变体 0
  [
    { x: 0, y: 0, cols: 3, rows: 2 },
    { x: 3, y: 0, cols: 6, rows: 4 },
    { x: 9, y: 0, cols: 3, rows: 2 },
    { x: 0, y: 2, cols: 3, rows: 2 },
    { x: 9, y: 2, cols: 3, rows: 4 },
    { x: 0, y: 4, cols: 4, rows: 4 },
    { x: 4, y: 4, cols: 2, rows: 2 },
    { x: 6, y: 4, cols: 3, rows: 2 },
    { x: 4, y: 6, cols: 2, rows: 2 },
    { x: 6, y: 6, cols: 2, rows: 2 },
    { x: 8, y: 6, cols: 2, rows: 2 },
    { x: 10, y: 6, cols: 2, rows: 2 },
  ],
  // 变体 1
  [
    { x: 0, y: 0, cols: 2, rows: 3 },
    { x: 2, y: 0, cols: 2, rows: 3 },
    { x: 4, y: 0, cols: 2, rows: 3 },
    { x: 6, y: 0, cols: 6, rows: 4 },
    { x: 0, y: 3, cols: 6, rows: 2 },
    { x: 6, y: 4, cols: 2, rows: 4 },
    { x: 8, y: 4, cols: 2, rows: 4 },
    { x: 10, y: 4, cols: 2, rows: 2 },
    { x: 0, y: 5, cols: 2, rows: 3 },
    { x: 2, y: 5, cols: 2, rows: 3 },
    { x: 4, y: 5, cols: 2, rows: 3 },
    { x: 10, y: 6, cols: 2, rows: 2 },
  ],
  // 变体 2
  [
    { x: 0, y: 0, cols: 6, rows: 4 },
    { x: 6, y: 0, cols: 6, rows: 3 },
    { x: 6, y: 3, cols: 4, rows: 3 },
    { x: 10, y: 3, cols: 2, rows: 2 },
    { x: 0, y: 4, cols: 4, rows: 2 },
    { x: 4, y: 4, cols: 2, rows: 2 },
    { x: 10, y: 5, cols: 2, rows: 3 },
    { x: 0, y: 6, cols: 2, rows: 2 },
    { x: 2, y: 6, cols: 2, rows: 2 },
    { x: 4, y: 6, cols: 2, rows: 2 },
    { x: 6, y: 6, cols: 2, rows: 2 },
    { x: 8, y: 6, cols: 2, rows: 2 },
  ],
  // 变体 3
  [
    { x: 0, y: 0, cols: 2, rows: 2 },
    { x: 2, y: 0, cols: 2, rows: 2 },
    { x: 4, y: 0, cols: 4, rows: 3 },
    { x: 8, y: 0, cols: 2, rows: 4 },
    { x: 10, y: 0, cols: 2, rows: 4 },
    { x: 0, y: 2, cols: 2, rows: 3 },
    { x: 2, y: 2, cols: 2, rows: 2 },
    { x: 4, y: 3, cols: 4, rows: 3 },
    { x: 2, y: 4, cols: 2, rows: 2 },
    { x: 8, y: 4, cols: 4, rows: 4 },
    { x: 0, y: 5, cols: 2, rows: 3 },
    { x: 2, y: 6, cols: 6, rows: 2 },
  ],
];

const flipX = (slots: BlockSlot[]): BlockSlot[] =>
  slots.map((slot) => ({
    ...slot,
    x: BLOCK_COLS - slot.x - slot.cols,
  }));

const flipY = (slots: BlockSlot[]): BlockSlot[] =>
  slots.map((slot) => ({
    ...slot,
    y: BLOCK_ROWS - slot.y - slot.rows,
  }));

const REFLECTIONS: Array<(slots: BlockSlot[]) => BlockSlot[]> = [
  (slots) => slots,
  flipX,
  flipY,
  (slots) => flipX(flipY(slots)),
];

const ORIENTED_TEMPLATES: BlockSlot[][] = TEMPLATES.flatMap((template) =>
  REFLECTIONS.map((reflect) => reflect(template))
);

const ORIENTED_REFLOWS: BlockSlot[][][] = BLOCK_REFLOWS.flatMap((perSlot) =>
  REFLECTIONS.map((reflect) => perSlot.map(reflect))
);

export const BLOCK_ORIENTATION_COUNT = ORIENTED_TEMPLATES.length;

const mixBlockCoords = (blockColumn: number, blockRow: number): number => {
  let value = Math.imul(blockColumn, 0x9e3779b1) ^ Math.imul(blockRow, 0x85ebca6b);
  value = Math.imul(value ^ (value >>> 15), 0x2c1b3c6d);
  value ^= value >>> 12;
  return value >>> 0;
};

export const getBlockOrientation = (blockColumn: number, blockRow: number): number => {
  const count = TEMPLATES.length;
  const template = (((blockColumn + blockRow * 2) % count) + count) % count;
  return template * REFLECTIONS.length + (mixBlockCoords(blockColumn, blockRow) % REFLECTIONS.length);
};

export const getBlockTemplate = (blockColumn: number, blockRow: number): BlockSlot[] =>
  ORIENTED_TEMPLATES[getBlockOrientation(blockColumn, blockRow)];

export const getBlockReflow = (
  blockColumn: number,
  blockRow: number,
  expandedSlot: number
): BlockSlot[] | null => {
  if (expandedSlot < 0 || expandedSlot >= SLOTS_PER_BLOCK) return null;
  return ORIENTED_REFLOWS[getBlockOrientation(blockColumn, blockRow)][expandedSlot];
};
