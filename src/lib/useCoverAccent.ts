import { useEffect, useState } from 'react';
import type { CoverPalette } from '../components/player/playerDetailTypes';

const SAMPLE_SIZE = 40;
const MAX_CACHE_ENTRIES = 512;

const palettePromiseCache = new Map<string, Promise<CoverPalette | null>>();
const resolvedPaletteCache = new Map<string, CoverPalette>();

interface SwatchStat {
  red: number;
  green: number;
  blue: number;
  count: number;
  h: number;
  s: number;
  l: number;
  chroma: number;
  midtone: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) * 0.5;

  if (delta === 0) {
    return [0, 0, l];
  }

  const s = delta / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === rn) {
    h = ((gn - bn) / delta) % 6;
  } else if (max === gn) {
    h = (bn - rn) / delta + 2;
  } else {
    h = (rn - gn) / delta + 4;
  }
  h *= 60;
  if (h < 0) h += 360;

  return [h, clamp(s, 0, 1), clamp(l, 0, 1)];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 1);
  const light = clamp(l, 0, 1);

  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = light - c * 0.5;

  let rn = 0;
  let gn = 0;
  let bn = 0;

  if (hue < 60) {
    rn = c;
    gn = x;
  } else if (hue < 120) {
    rn = x;
    gn = c;
  } else if (hue < 180) {
    gn = c;
    bn = x;
  } else if (hue < 240) {
    gn = x;
    bn = c;
  } else if (hue < 300) {
    rn = x;
    bn = c;
  } else {
    rn = c;
    bn = x;
  }

  return [
    Math.round(clamp((rn + m) * 255, 0, 255)),
    Math.round(clamp((gn + m) * 255, 0, 255)),
    Math.round(clamp((bn + m) * 255, 0, 255)),
  ];
}

function hueDistance(h1: number, h2: number): number {
  const diff = Math.abs(h1 - h2) % 360;
  return diff > 180 ? 360 - diff : diff;
}

function perceptualRgbDistance(
  a: readonly [number, number, number],
  b: readonly [number, number, number]
): number {
  const rMean = (a[0] + b[0]) * 0.5;
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  const weighted =
    (2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db;
  return Math.sqrt(weighted) / 765;
}

function formatRgb(r: number, g: number, b: number): string {
  return `rgb(${r} ${g} ${b})`;
}

function samplePalette(image: HTMLImageElement): CoverPalette | null {
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  const context = canvas.getContext('2d');
  if (!context) return null;

  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  const { data } = context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);

  const buckets = new Map<number, { red: number; green: number; blue: number; count: number }>();
  let sampledPixels = 0;

  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 128) continue;

    const red = data[index];
    const green = data[index + 1];
    const blue = data[index + 2];
    const key = (red >> 5) * 64 + (green >> 5) * 8 + (blue >> 5);
    const bucket = buckets.get(key) ?? { red: 0, green: 0, blue: 0, count: 0 };
    bucket.red += red;
    bucket.green += green;
    bucket.blue += blue;
    bucket.count += 1;
    buckets.set(key, bucket);
    sampledPixels += 1;
  }

  if (sampledPixels === 0 || buckets.size === 0) return null;

  const swatches: SwatchStat[] = [];
  let primary: SwatchStat | null = null;
  let bestScore = 0;

  for (const bucket of buckets.values()) {
    const red = Math.round(bucket.red / bucket.count);
    const green = Math.round(bucket.green / bucket.count);
    const blue = Math.round(bucket.blue / bucket.count);
    const max = Math.max(red, green, blue) / 255;
    const min = Math.min(red, green, blue) / 255;
    const chroma = max - min;
    const midtone = 1 - Math.abs(max + min - 1);
    const [h, s, l] = rgbToHsl(red, green, blue);

    const swatch: SwatchStat = {
      red,
      green,
      blue,
      count: bucket.count,
      h,
      s,
      l,
      chroma,
      midtone,
    };
    swatches.push(swatch);

    // Prefer characteristic colors with enough coverage to rule out small flecks.
    const coverage = Math.min(1, bucket.count / (sampledPixels * 0.025));
    const score = Math.sqrt(bucket.count) * coverage * (0.14 + chroma) * (0.5 + 0.5 * midtone);
    if (score > bestScore) {
      bestScore = score;
      primary = swatch;
    }
  }

  if (!primary) return null;

  const primaryRgb: readonly [number, number, number] = [primary.red, primary.green, primary.blue];

  // Select a distinct secondary swatch preferring hue and perceptual distance from primary.
  let secondarySwatch: SwatchStat | null = null;
  let bestSecondaryScore = 0;

  for (const swatch of swatches) {
    if (swatch === primary) continue;

    const colorDist = perceptualRgbDistance(primaryRgb, [swatch.red, swatch.green, swatch.blue]);
    if (colorDist < 0.16) continue;

    const hueDistNorm = hueDistance(primary.h, swatch.h) / 180;
    const bothChromatic = primary.s > 0.12 && swatch.s > 0.12;
    if (bothChromatic && hueDistNorm < 0.12 && colorDist < 0.28) continue;

    const coverage = Math.min(1, swatch.count / (sampledPixels * 0.015));
    const separation = bothChromatic ? 0.58 * hueDistNorm + 0.42 * colorDist : colorDist;
    const score =
      Math.sqrt(swatch.count) *
      coverage *
      (0.12 + swatch.chroma) *
      (0.45 + 0.55 * swatch.midtone) *
      separation;

    if (score > bestSecondaryScore) {
      bestSecondaryScore = score;
      secondarySwatch = swatch;
    }
  }

  let secondaryRgb: [number, number, number];
  if (secondarySwatch) {
    secondaryRgb = [secondarySwatch.red, secondarySwatch.green, secondarySwatch.blue];
  } else if (primary.s < 0.08) {
    // Monochrome / neutral cover: keep a calm tonal counterpart without artificial neon.
    const shiftedLightness = primary.l > 0.5 ? primary.l - 0.18 : primary.l + 0.18;
    secondaryRgb = hslToRgb(
      (primary.h + 24) % 360,
      clamp(primary.s + 0.04, 0, 0.12),
      clamp(shiftedLightness, 0.22, 0.78)
    );
  } else {
    // Single-hue cover: derive an analogous Monet companion tone.
    const shiftedLightness = primary.l > 0.56 ? primary.l - 0.1 : primary.l + 0.1;
    secondaryRgb = hslToRgb(
      (primary.h + 38) % 360,
      clamp(primary.s * 0.88, 0.18, 0.72),
      clamp(shiftedLightness, 0.28, 0.72)
    );
  }

  // Derive deep rich ambient shade from dominant mid/dark pixels.
  let ambientWeightSum = 0;
  let ambientRedSum = 0;
  let ambientGreenSum = 0;
  let ambientBlueSum = 0;

  for (const swatch of swatches) {
    if (swatch.l > 0.62) continue;
    // Focus weight around deep-to-mid luminance (0.10..0.44), avoiding near-black clipping.
    const darkMidAffinity = clamp(1 - Math.abs(swatch.l - 0.25) / 0.4, 0.12, 1);
    const weight = swatch.count * darkMidAffinity * (0.28 + swatch.chroma * 1.45);
    ambientWeightSum += weight;
    ambientRedSum += swatch.red * weight;
    ambientGreenSum += swatch.green * weight;
    ambientBlueSum += swatch.blue * weight;
  }

  let ambientRgb: [number, number, number];
  if (ambientWeightSum > sampledPixels * 0.03) {
    const rawR = ambientRedSum / ambientWeightSum;
    const rawG = ambientGreenSum / ambientWeightSum;
    const rawB = ambientBlueSum / ambientWeightSum;
    const [ah, as, al] = rgbToHsl(rawR, rawG, rawB);
    ambientRgb = hslToRgb(ah, clamp(as * 1.06, 0, 0.58), clamp(al, 0.1, 0.24));
  } else {
    // Cover is predominantly bright/high-key: anchor ambient to primary hue in a deep shade.
    ambientRgb = hslToRgb(primary.h, clamp(primary.s * 0.72, 0, 0.52), 0.16);
  }

  return {
    accent: formatRgb(primary.red, primary.green, primary.blue),
    secondary: formatRgb(secondaryRgb[0], secondaryRgb[1], secondaryRgb[2]),
    ambient: formatRgb(ambientRgb[0], ambientRgb[1], ambientRgb[2]),
    rgb: primaryRgb,
  };
}

function storeResolvedPalette(coverUrl: string, palette: CoverPalette): void {
  if (resolvedPaletteCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = resolvedPaletteCache.keys().next().value;
    if (oldestKey !== undefined) {
      resolvedPaletteCache.delete(oldestKey);
      palettePromiseCache.delete(oldestKey);
    }
  }
  resolvedPaletteCache.set(coverUrl, palette);
}

function loadPalette(coverUrl: string): Promise<CoverPalette | null> {
  const cachedResolved = resolvedPaletteCache.get(coverUrl);
  if (cachedResolved) return Promise.resolve(cachedResolved);

  const cachedPromise = palettePromiseCache.get(coverUrl);
  if (cachedPromise) return cachedPromise;

  const pending = new Promise<CoverPalette | null>((resolve) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.referrerPolicy = 'no-referrer';
    image.onload = () => {
      try {
        resolve(samplePalette(image));
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = coverUrl;
  }).then((palette) => {
    if (palette) {
      storeResolvedPalette(coverUrl, palette);
    } else {
      palettePromiseCache.delete(coverUrl);
    }
    return palette;
  });

  palettePromiseCache.set(coverUrl, pending);
  return pending;
}

export function useCoverPalette(coverUrl?: string): CoverPalette | null {
  const [result, setResult] = useState<{ coverUrl: string; palette: CoverPalette } | null>(() => {
    if (!coverUrl) return null;
    const cached = resolvedPaletteCache.get(coverUrl);
    return cached ? { coverUrl, palette: cached } : null;
  });

  useEffect(() => {
    if (!coverUrl) return;

    const cached = resolvedPaletteCache.get(coverUrl);
    if (cached) {
      setResult((prev) =>
        prev && prev.coverUrl === coverUrl && prev.palette === cached
          ? prev
          : { coverUrl, palette: cached }
      );
      return;
    }

    let cancelled = false;
    void loadPalette(coverUrl).then((palette) => {
      if (!cancelled) setResult(palette ? { coverUrl, palette } : null);
    });
    return () => {
      cancelled = true;
    };
  }, [coverUrl]);

  if (!coverUrl) return null;
  const cached = resolvedPaletteCache.get(coverUrl);
  if (cached) return cached;
  return result && result.coverUrl === coverUrl ? result.palette : null;
}

export function useCoverAccent(coverUrl?: string): string | null {
  const palette = useCoverPalette(coverUrl);
  return palette ? palette.accent : null;
}
