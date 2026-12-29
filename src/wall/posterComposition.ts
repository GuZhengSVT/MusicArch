export const BRAVAIS_TILT_DEG = -10;
export const BRAVAIS_SEAM_POSTER_MIN_WIDTH = 440;
export const BRAVAIS_SEAM_POSTER_MAX_WIDTH = 640;
export const BRAVAIS_SEAM_POSTER_VIEWPORT_RATIO = 0.44;
export const BRAVAIS_POSTER_SCRAP_COUNT = 2;
export const BRAVAIS_POSTER_SHAPE_RISE = 100;

export type BravaisPosterShape =
  | { kind: 'polygon'; points: readonly (readonly [number, number])[] }
  | { kind: 'circle'; cx: number; cy: number };

export type BravaisPosterScrap = { x: number; y: number; size: number; deg: number; opacity: number };

export type BravaisPosterComposition = {
  shape: BravaisPosterShape;
  ghost: { x: number; y: number };
  through: readonly { y: number; deg: number }[];
  scraps: readonly BravaisPosterScrap[];
  hatch: { side: 'left' | 'right'; y: number };
  dots: { x: number; y: number };
};

export const hashPosterSeed = (seed: string) => {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash = Math.imul(hash ^ seed.charCodeAt(index), 16777619) >>> 0;
  }
  return hash;
};

export const createRandom = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
};

const SHAPES: readonly BravaisPosterShape[] = [
  { kind: 'polygon', points: [[18, 0], [100, 0], [100, 58], [46, 74]] },
  { kind: 'polygon', points: [[0, 0], [100, 0], [100, 50], [0, 66]] },
  { kind: 'polygon', points: [[44, 0], [100, 0], [100, 66], [58, 76]] },
  { kind: 'circle', cx: 64, cy: 30 },
];

const SCRAP_SPOTS: readonly { x: number; y: number }[] = [
  { x: -2, y: 30 },
  { x: 4, y: 20 },
  { x: 30, y: 24 },
  { x: 16, y: 40 },
];

const SCRAP_MIN_GAP = 10;

export const resolvePosterComposition = (seed: string): BravaisPosterComposition => {
  const random = createRandom(hashPosterSeed(seed));
  const between = (min: number, max: number) => min + (max - min) * random();
  const base = SHAPES[Math.floor(random() * SHAPES.length)];
  const mirror = random() < 0.4;
  const flip = (x: number) => (mirror ? 100 - x : x);
  const shape: BravaisPosterShape =
    base.kind === 'polygon'
      ? { kind: 'polygon', points: base.points.map(([x, y]) => [flip(x), y] as const) }
      : { kind: 'circle', cx: flip(base.cx), cy: base.cy };
  const ghostSign = random() < 0.5 ? -1 : 1;
  const spots = [...SCRAP_SPOTS];
  const scraps: BravaisPosterScrap[] = [];
  for (let rank = 0; rank < BRAVAIS_POSTER_SCRAP_COUNT; rank += 1) {
    const candidates = spots.filter((spot) => scraps.every((other) => Math.abs(other.y - spot.y) >= SCRAP_MIN_GAP));
    const spot = candidates[Math.floor(random() * candidates.length)] || spots[0];
    const idx = spots.indexOf(spot);
    if (idx >= 0) spots.splice(idx, 1);
    scraps.push({
      x: spot.x,
      y: spot.y,
      size: [8, 5][rank] * between(0.85, 1.15),
      deg: between(-9, 9),
      opacity: [0.8, 0.55][rank],
    });
  }
  return {
    shape,
    ghost: { x: 16 * ghostSign * (mirror ? -1 : 1), y: 16 },
    through: [
      { y: between(8, 18), deg: between(2, 7) * (random() < 0.5 ? -1 : 1) },
      { y: between(78, 88), deg: between(3, 8) * (random() < 0.5 ? -1 : 1) },
    ],
    scraps,
    hatch: { side: mirror ? 'right' : 'left', y: between(11, 16) },
    dots: { x: between(30, 56), y: between(7, 11) },
  };
};

type PosterPoints = readonly (readonly [number, number])[];

export const risePosterPoints = (points: PosterPoints, rise = BRAVAIS_POSTER_SHAPE_RISE): PosterPoints =>
  points.map(([x, y], index) => {
    if (y !== 0) return [x, y] as const;
    const previous = points[(index - 1 + points.length) % points.length];
    const next = points[(index + 1) % points.length];
    const side = previous[1] !== 0 ? previous : next[1] !== 0 ? next : null;
    if (!side) return [x, -rise] as const;
    return [x + ((x - side[0]) / side[1]) * rise, -rise] as const;
  });

export const posterShapeClipPath = (shape: BravaisPosterShape) => {
  const top = (y: number) => `${(y + BRAVAIS_POSTER_SHAPE_RISE).toFixed(3)}cqh`;
  if (shape.kind === 'circle') return `circle(min(34cqw, 27cqh) at ${shape.cx}% ${top(shape.cy)})`;
  return `polygon(${risePosterPoints(shape.points).map(([x, y]) => `${x.toFixed(3)}% ${top(y)}`).join(', ')})`;
};

function segmentWords(text: string): { text: string; wordLike: boolean }[] {
  const IntlAny = Intl as unknown as { Segmenter?: new (loc?: string, opts?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string; isWordLike?: boolean }> } };
  if (typeof IntlAny?.Segmenter === 'function') {
    const seg = new IntlAny.Segmenter(undefined, { granularity: 'word' });
    return Array.from(seg.segment(text), (part) => ({
      text: part.segment,
      wordLike: Boolean(part.isWordLike),
    }));
  }
  return text.split(/(\s+)/).filter(Boolean).map((s) => ({
    text: s,
    wordLike: /\S/.test(s),
  }));
}

export const splitHeroWord = (title: string): { text: string; hero: boolean }[] => {
  const parts = segmentWords(title);
  let heroIndex = -1;
  let heroLength = 0;
  parts.forEach((part, index) => {
    const length = [...part.text].length;
    if (part.wordLike && length > heroLength) {
      heroIndex = index;
      heroLength = length;
    }
  });
  if (parts.filter((part) => part.wordLike).length < 2) heroIndex = -1;
  return parts.map((part, index) => ({ text: part.text, hero: index === heroIndex }));
};

export const scrapWords = (titles: readonly string[]): string[] => {
  const used = new Set<string>();
  const words: string[] = [];
  for (const raw of titles) {
    const title = raw.trim();
    if (!title) continue;
    const titleWords = segmentWords(title)
      .filter((part) => part.wordLike)
      .map((part) => part.text);
    const byLength = titleWords.length < 2 ? [] : [...titleWords].sort((a, b) => [...b].length - [...a].length);
    const word = [...byLength, [...title].slice(0, 2).join('')].find(
      (candidate) => candidate && !used.has(candidate.toLocaleLowerCase())
    );
    if (!word) continue;
    used.add(word.toLocaleLowerCase());
    words.push(word);
    if (words.length === BRAVAIS_POSTER_SCRAP_COUNT) break;
  }
  return words;
};

const SAFE_MARGIN_PX = 14;

export const posterSafeArea = ({ width, height, deg }: { width: number; height: number; deg: number }) => {
  if (Math.abs(deg) < 0.01 || width <= 0 || height <= 0) return { scale: 1, offsetY: 0 };
  const radians = (deg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const half = height / 2;

  const rangeFor = (scale: number) => {
    let low = -Infinity;
    let high = Infinity;
    const bound = (coefficient: number, constant: number, min: number, max: number) => {
      if (Math.abs(coefficient) < 1e-9) {
        if (constant < min || constant > max) low = Infinity;
        return;
      }
      const a = (min - constant) / coefficient;
      const b = (max - constant) / coefficient;
      low = Math.max(low, Math.min(a, b));
      high = Math.min(high, Math.max(a, b));
    };
    for (const rx of [-scale * width, 0]) {
      for (const extra of [0, scale * height]) {
        const base = extra - half;
        bound(-sin, width + rx * cos - base * sin, SAFE_MARGIN_PX, Infinity);
        bound(cos, half + rx * sin + base * cos, SAFE_MARGIN_PX, height - SAFE_MARGIN_PX);
      }
    }
    return { low, high };
  };

  let lo = 0.5;
  let hi = 1;
  if (rangeFor(1).low <= rangeFor(1).high) lo = 1;
  else {
    for (let step = 0; step < 24; step += 1) {
      const mid = (lo + hi) / 2;
      const range = rangeFor(mid);
      if (range.low <= range.high) lo = mid;
      else hi = mid;
    }
  }
  const range = rangeFor(lo);
  const centred = ((1 - lo) * height) / 2;
  const offsetY = Number.isFinite(range.low) ? Math.min(Math.max(centred, range.low), range.high) : centred;
  return { scale: lo, offsetY };
};

export const rotateAround = (x: number, y: number, pivot: { pivotX: number; pivotY: number }, deg: number) => {
  const radians = (deg * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const dx = x - pivot.pivotX;
  const dy = y - pivot.pivotY;
  return { x: pivot.pivotX + dx * cos - dy * sin, y: pivot.pivotY + dx * sin + dy * cos };
};

export const getTiltReach = (view: { width: number; height: number }, tilt: { deg: number; pivotX: number; pivotY: number }) => {
  if (Math.abs(tilt.deg) < 0.001) return { left: 0, right: 0, top: 0, bottom: 0 };
  const corners = [
    [0, 0],
    [view.width, 0],
    [0, view.height],
    [view.width, view.height],
  ].map(([x, y]) => rotateAround(x, y, tilt, -tilt.deg));
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  return {
    left: -Math.min(...xs),
    right: Math.max(...xs) - view.width,
    top: -Math.min(...ys),
    bottom: Math.max(...ys) - view.height,
  };
};

export const withTilt = (transform: string, tilt: { deg: number; pivotX: number; pivotY: number }) =>
  Math.abs(tilt.deg) < 0.001
    ? transform
    : `translate(${tilt.pivotX}px, ${tilt.pivotY}px) rotate(${tilt.deg}deg) translate(${-tilt.pivotX}px, ${-tilt.pivotY}px) ${transform}`;
