import type { PointArrays } from '../las/points';
import { colorByElevation, type ColorLut } from './colormap';

export type ColorMode = 'elevation' | 'classification' | 'intensity' | 'rgb' | 'project';

/** ASPRS LAS 1.4 standard classes (R15). Unlisted codes use the "unclassified" grey. */
export const ASPRS_CLASSES: readonly { code: number; name: string; rgb: readonly [number, number, number] }[] = [
  { code: 0, name: 'Created, never classified', rgb: [150, 150, 150] },
  { code: 1, name: 'Unclassified', rgb: [170, 170, 170] },
  { code: 2, name: 'Ground', rgb: [166, 116, 62] },
  { code: 3, name: 'Low vegetation', rgb: [190, 225, 120] },
  { code: 4, name: 'Medium vegetation', rgb: [100, 190, 70] },
  { code: 5, name: 'High vegetation', rgb: [30, 120, 40] },
  { code: 6, name: 'Building', rgb: [230, 90, 60] },
  { code: 7, name: 'Low point (noise)', rgb: [255, 0, 255] },
  { code: 8, name: 'Model key / reserved', rgb: [255, 255, 0] },
  { code: 9, name: 'Water', rgb: [50, 120, 230] },
  { code: 10, name: 'Rail', rgb: [120, 80, 50] },
  { code: 11, name: 'Road surface', rgb: [80, 80, 90] },
  { code: 12, name: 'Overlap / reserved', rgb: [200, 200, 120] },
  { code: 13, name: 'Wire - guard', rgb: [240, 240, 240] },
  { code: 14, name: 'Wire - conductor', rgb: [255, 220, 0] },
  { code: 15, name: 'Transmission tower', rgb: [200, 40, 40] },
  { code: 16, name: 'Wire - connector', rgb: [240, 160, 0] },
  { code: 17, name: 'Bridge deck', rgb: [150, 110, 200] },
  { code: 18, name: 'High noise', rgb: [255, 80, 200] },
  { code: 19, name: 'Overhead structure', rgb: [140, 140, 200] },
  { code: 20, name: 'Ignored ground', rgb: [120, 90, 60] },
  { code: 21, name: 'Snow', rgb: [230, 250, 255] },
  { code: 22, name: 'Temporal exclusion', rgb: [90, 90, 90] },
];

export function buildClassificationLut(): ColorLut {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) lut.set([170, 170, 170], i * 3);
  for (const c of ASPRS_CLASSES) lut.set(c.rgb, c.code * 3);
  return lut;
}

export function colorByClassification(classification: Uint8Array, lut: ColorLut): Uint8Array {
  const n = classification.length;
  const out = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    const k = classification[i]! * 3;
    out[i * 3] = lut[k]!;
    out[i * 3 + 1] = lut[k + 1]!;
    out[i * 3 + 2] = lut[k + 2]!;
  }
  return out;
}

/** Grey ramp over [lo, hi]; values outside clamp. */
export function colorByIntensity(intensity: Uint16Array, lo: number, hi: number): Uint8Array {
  const n = intensity.length;
  const out = new Uint8Array(n * 3);
  const scale = hi > lo ? 255 / (hi - lo) : 0;
  for (let i = 0; i < n; i++) {
    let v = ((intensity[i]! - lo) * scale) | 0;
    v = v < 0 ? 0 : v > 255 ? 255 : v;
    out[i * 3] = v;
    out[i * 3 + 1] = v;
    out[i * 3 + 2] = v;
  }
  return out;
}

/** [lo, hi] quantiles of intensity, from a 65536-bin histogram (no sort, no copy). */
export function intensityRange(intensity: Uint16Array, lo: number, hi: number): [number, number] {
  const n = intensity.length;
  if (n === 0) return [0, 0];
  const hist = new Uint32Array(65536);
  for (let i = 0; i < n; i++) hist[intensity[i]!]!++;
  const at = (q: number): number => {
    const target = q * (n - 1);
    let acc = 0;
    for (let v = 0; v < 65536; v++) {
      acc += hist[v]!;
      if (acc > target) return v;
    }
    return 65535;
  };
  return [at(lo), at(hi)];
}

/** Distinct colours for the "project" mode (seams between projects). */
export const PROJECT_PALETTE: readonly (readonly [number, number, number])[] = [
  [230, 159, 0],
  [86, 180, 233],
  [0, 158, 115],
  [240, 228, 66],
  [0, 114, 178],
  [213, 94, 0],
  [204, 121, 167],
  [200, 200, 200],
];

export function colorConstant(n: number, rgb: readonly [number, number, number]): Uint8Array {
  const out = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    out[i * 3] = rgb[0];
    out[i * 3 + 1] = rgb[1];
    out[i * 3 + 2] = rgb[2];
  }
  return out;
}

export interface ColorParams {
  readonly mode: ColorMode;
  /** Colour for the "project" mode. */
  readonly projectColor: readonly [number, number, number];
  readonly zRange: readonly [number, number];
  readonly intensityRange: readonly [number, number];
  readonly elevationLut: ColorLut;
  readonly classLut: ColorLut;
}

/** Per-point colours for a node. RGB mode falls back to elevation when the node has no colour. */
export function colorize(p: PointArrays, c: ColorParams): Uint8Array {
  switch (c.mode) {
    case 'classification':
      return colorByClassification(p.classification, c.classLut);
    case 'intensity':
      return colorByIntensity(p.intensity, c.intensityRange[0], c.intensityRange[1]);
    case 'rgb':
      if (p.rgb) return p.rgb;
      return colorByElevation(p.positions, c.zRange[0], c.zRange[1], c.elevationLut);
    case 'project':
      return colorConstant(p.count, c.projectColor);
    case 'elevation':
      return colorByElevation(p.positions, c.zRange[0], c.zRange[1], c.elevationLut);
  }
}

/** Noise classes: low point (7) and high noise (18). */
export const NOISE_CLASSES: readonly number[] = [7, 18];
/** Class 11 in LAS 1.0-1.3 data that follows USGS Lidar Base Specification v1.0: "withheld". */
export const LEGACY_WITHHELD_CLASS = 11;

/**
 * 256-entry table: 1 for a class code to show, 0 to hide. `legacy` selects
 * the LAS 1.0-1.3 meaning of class 11 (withheld, so noise).
 */
export function classKeepLut(groundOnly: boolean, hideNoise: boolean, legacy = false): Uint8Array {
  const keep = new Uint8Array(256);
  if (groundOnly) keep[2] = 1;
  else keep.fill(1);
  if (hideNoise) {
    for (const c of NOISE_CLASSES) keep[c] = 0;
    if (legacy) keep[LEGACY_WITHHELD_CLASS] = 0;
  }
  return keep;
}

/**
 * Indices of points whose class has `keep[class] = 1` and that are not marked
 * in `drop` (when given), or null when every point passes.
 */
export function classFilterIndices(classification: Uint8Array, keep: Uint8Array, drop: Uint8Array | null = null): Uint32Array | null {
  const n = classification.length;
  let m = 0;
  for (let i = 0; i < n; i++) m += keep[classification[i]!]! & (drop ? drop[i]! ^ 1 : 1);
  if (m === n) return null;
  const idx = new Uint32Array(m);
  for (let i = 0, j = 0; i < n; i++) if (keep[classification[i]!] && !(drop && drop[i])) idx[j++] = i;
  return idx;
}

/** Sets flags[c] = 1 for each class code c that occurs. */
export function classesPresent(classification: Uint8Array, flags: Uint8Array = new Uint8Array(256)): Uint8Array {
  const out = flags.slice();
  for (let i = 0; i < classification.length; i++) out[classification[i]!] = 1;
  return out;
}

/** Gathers `size`-wide records at `idx`. */
export function gather<T extends Float32Array | Uint8Array>(src: T, size: number, idx: Uint32Array, make: (n: number) => T): T {
  const out = make(idx.length * size);
  for (let j = 0; j < idx.length; j++) {
    const i = idx[j]! * size;
    for (let k = 0; k < size; k++) out[j * size + k] = src[i + k]!;
  }
  return out;
}
