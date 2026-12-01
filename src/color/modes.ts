import type { PointArrays } from '../las/points';
import { colorByElevation, type ColorLut } from './colormap';

export type ColorMode = 'elevation' | 'classification' | 'intensity' | 'rgb' | 'project';

export interface ClassInfo {
  readonly code: number;
  /** Plain name for the legend and the readout. */
  readonly name: string;
  readonly rgb: readonly [number, number, number];
}

/**
 * ASPRS LAS 1.4 standard classes (R15), with plain names. Unlisted codes use
 * the "unclassified" grey.
 */
export const ASPRS_CLASSES: readonly ClassInfo[] = [
  { code: 0, name: 'Never classified', rgb: [150, 150, 150] },
  { code: 1, name: 'Unclassified', rgb: [170, 170, 170] },
  { code: 2, name: 'Ground', rgb: [166, 116, 62] },
  { code: 3, name: 'Low vegetation', rgb: [190, 225, 120] },
  { code: 4, name: 'Medium vegetation', rgb: [100, 190, 70] },
  { code: 5, name: 'Trees and tall plants', rgb: [30, 120, 40] },
  { code: 6, name: 'Building', rgb: [230, 90, 60] },
  { code: 7, name: 'Stray point (low)', rgb: [255, 0, 255] },
  { code: 8, name: 'Key ground point', rgb: [255, 255, 0] },
  { code: 9, name: 'Water', rgb: [50, 120, 230] },
  { code: 10, name: 'Rail', rgb: [120, 80, 50] },
  { code: 11, name: 'Road surface', rgb: [80, 80, 90] },
  { code: 12, name: 'Overlap', rgb: [200, 200, 120] },
  { code: 13, name: 'Wire (guard)', rgb: [240, 240, 240] },
  { code: 14, name: 'Power line', rgb: [255, 220, 0] },
  { code: 15, name: 'Power tower', rgb: [200, 40, 40] },
  { code: 16, name: 'Wire (connector)', rgb: [240, 160, 0] },
  { code: 17, name: 'Bridge deck', rgb: [150, 110, 200] },
  { code: 18, name: 'Stray point (high)', rgb: [255, 80, 200] },
  { code: 19, name: 'Overhead structure', rgb: [140, 140, 200] },
  { code: 20, name: 'Ground near water edges', rgb: [120, 90, 60] },
  { code: 21, name: 'Snow', rgb: [230, 250, 255] },
  { code: 22, name: 'Left out (changed over time)', rgb: [90, 90, 90] },
];

/**
 * The class codes that a survey follows, from the USGS Lidar Base
 * Specification (LBS) of its time:
 * - 'usgs-2012': LBS v1.0 (August 2012 to September 2014) and older surveys.
 *   Class 10 is "ignored ground" near breaklines, class 11 is "withheld";
 *   class 17 is not defined (one 2013 survey uses it for 15 % of its points,
 *   at all heights), so it gets a neutral name.
 * - 'usgs-2014': LBS v1.1-v1.2 (October 2014 to January 2018). Class 10 is
 *   still "ignored ground"; class 17 is "bridge deck".
 * - 'asprs': LBS v1.3 (February 2018) and later, which follow the ASPRS LAS 1.4
 *   codes: "ignored ground" moved to class 20, and class 10 is "rail".
 */
export type ClassScheme = 'usgs-2012' | 'usgs-2014' | 'asprs';

/** Codes whose meaning differs from ASPRS_CLASSES in the older schemes. */
const SCHEME_CLASSES: Readonly<Record<ClassScheme, readonly ClassInfo[]>> = {
  'usgs-2012': [
    { code: 10, name: 'Ground near water edges', rgb: [120, 90, 60] },
    { code: 11, name: 'Left out (withheld)', rgb: [90, 90, 90] },
    { code: 17, name: 'Other (set by the survey)', rgb: [150, 150, 175] },
  ],
  'usgs-2014': [
    { code: 10, name: 'Ground near water edges', rgb: [120, 90, 60] },
    { code: 11, name: 'Left out (withheld)', rgb: [90, 90, 90] },
  ],
  asprs: [],
};

/**
 * The class scheme of a survey (see ClassScheme), from its acquisition year.
 *
 * The LAS version of the data cannot tell: the 3DEP EPT nodes are LAS 1.2
 * point format 1 for all surveys. The acquisition year is the best sign of
 * the specification that the survey followed; a survey without a year counts
 * as older.
 */
export function classSchemeOf(year: number | null): ClassScheme {
  if (year === null || year <= 2014) return 'usgs-2012';
  return year < 2018 ? 'usgs-2014' : 'asprs';
}

/** True for the schemes where class 11 is withheld (noise) and class 10 is ground. */
export function isLegacyScheme(s: ClassScheme): boolean {
  return s !== 'asprs';
}

/** Name and colour of a class code in a scheme. */
export function classInfo(code: number, scheme: ClassScheme): ClassInfo {
  return (
    SCHEME_CLASSES[scheme].find((c) => c.code === code) ??
    ASPRS_CLASSES.find((c) => c.code === code) ?? { code, name: 'Other', rgb: [170, 170, 170] }
  );
}

/** 256-entry class colour table of a scheme. */
export function buildClassificationLut(scheme: ClassScheme = 'asprs'): ColorLut {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) lut.set([170, 170, 170], i * 3);
  for (const c of ASPRS_CLASSES) lut.set(c.rgb, c.code * 3);
  for (const c of SCHEME_CLASSES[scheme]) lut.set(c.rgb, c.code * 3);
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

/** Darkest grey of the intensity ramp: black points vanish on the dark basemap. */
export const INTENSITY_FLOOR = 40;

/** How the intensity values of a survey map to grey: a stretch over [lo, hi], then a gamma. */
export interface IntensityStretch {
  readonly lo: number;
  readonly hi: number;
  readonly gamma: number;
}

/**
 * Grey ramp over [lo, hi] (values outside clamp), from INTENSITY_FLOOR to
 * white, through `gamma` (a value below 1 makes the dark values brighter).
 */
export function colorByIntensity(intensity: Uint16Array, lo: number, hi: number, gamma = 1): Uint8Array {
  const n = intensity.length;
  const out = new Uint8Array(n * 3);
  // One table entry per input value from lo to hi: a pow per value, not per point.
  const span = Math.max(0, hi - lo);
  const table = new Uint8Array(span + 1);
  for (let v = 0; v <= span; v++) table[v] = Math.round(INTENSITY_FLOOR + (255 - INTENSITY_FLOOR) * (span > 0 ? (v / span) ** gamma : 1));
  for (let i = 0; i < n; i++) {
    const d = intensity[i]! - lo;
    const g = d <= 0 ? table[0]! : d >= span ? table[span]! : table[d]!;
    out[i * 3] = g;
    out[i * 3 + 1] = g;
    out[i * 3 + 2] = g;
  }
  return out;
}

/** 65536-bin histogram of the values. */
function histogram(intensity: Uint16Array): Uint32Array {
  const hist = new Uint32Array(65536);
  for (let i = 0; i < intensity.length; i++) hist[intensity[i]!]!++;
  return hist;
}

/** The value at quantile q of a histogram of n values. */
function histQuantile(hist: Uint32Array, n: number, q: number): number {
  const target = q * (n - 1);
  let acc = 0;
  for (let v = 0; v < 65536; v++) {
    acc += hist[v]!;
    if (acc > target) return v;
  }
  return 65535;
}

/** [lo, hi] quantiles of intensity, from a 65536-bin histogram (no sort, no copy). */
export function intensityRange(intensity: Uint16Array, lo: number, hi: number): [number, number] {
  const n = intensity.length;
  if (n === 0) return [0, 0];
  const hist = histogram(intensity);
  return [histQuantile(hist, n, lo), histQuantile(hist, n, hi)];
}

/** Where the median intensity lands on the grey ramp (0 = INTENSITY_FLOOR, 1 = white). */
const INTENSITY_MEDIAN_TARGET = 0.6;

/**
 * Automatic contrast: a stretch over the 2-98 % quantiles, and a gamma that
 * puts the median at a light middle grey. Most surfaces reflect little, so a
 * linear ramp is almost black. The gamma stays in [0.25, 1]. With
 * `classification`, the noise classes (7, 18) are left out: they are hidden
 * by default, and many of them have intensity 0.
 */
export function intensityStretch(intensity: Uint16Array, classification: Uint8Array | null = null): IntensityStretch {
  const values = classification ? intensity.filter((_, i) => !NOISE_CLASSES.includes(classification[i]!)) : intensity;
  const n = values.length;
  if (n === 0) return { lo: 0, hi: 0, gamma: 1 };
  const hist = histogram(values);
  const lo = histQuantile(hist, n, 0.02);
  const hi = histQuantile(hist, n, 0.98);
  if (hi <= lo) return { lo, hi, gamma: 1 };
  const m = (histQuantile(hist, n, 0.5) - lo) / (hi - lo);
  const gamma = m <= 0 ? 0.25 : m >= 1 ? 1 : Math.log(INTENSITY_MEDIAN_TARGET) / Math.log(m);
  return { lo, hi, gamma: Math.max(0.25, Math.min(1, gamma)) };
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
  readonly intensity: IntensityStretch;
  readonly elevationLut: ColorLut;
  readonly classLut: ColorLut;
}

/** Per-point colours for a node. RGB mode falls back to elevation when the node has no colour. */
export function colorize(p: PointArrays, c: ColorParams): Uint8Array {
  switch (c.mode) {
    case 'classification':
      return colorByClassification(p.classification, c.classLut);
    case 'intensity':
      return colorByIntensity(p.intensity, c.intensity.lo, c.intensity.hi, c.intensity.gamma);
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
/** Class 11 in older USGS surveys (Lidar Base Specification v1.0): "withheld". */
export const LEGACY_WITHHELD_CLASS = 11;
/** Ground near breaklines ("ignored ground"): class 20, and class 10 in older USGS surveys. */
const IGNORED_GROUND_CLASS = 20;
const LEGACY_IGNORED_GROUND_CLASS = 10;

/**
 * 256-entry table: 1 for a class code to show, 0 to hide. `legacy` selects
 * the older USGS meanings: class 11 is withheld (so noise), class 10 is ground.
 */
export function classKeepLut(groundOnly: boolean, hideNoise: boolean, legacy = false): Uint8Array {
  const keep = new Uint8Array(256);
  if (groundOnly) {
    keep[2] = 1;
    keep[legacy ? LEGACY_IGNORED_GROUND_CLASS : IGNORED_GROUND_CLASS] = 1;
  } else keep.fill(1);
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
