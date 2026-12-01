import type { ColorLut } from '../color/colormap';

/** Costmap raster colouring. Pure. */

export type RasterValues = Float32Array | Float64Array | Uint8Array | Int8Array | Uint16Array | Int16Array | Uint32Array | Int32Array;

const isValid = (v: number, nodata: number | null): boolean => Number.isFinite(v) && (nodata === null || v !== nodata);

/** [lo, hi] quantiles of the valid cells, from a sorted sample of at most 100k values. */
export function rasterRange(values: RasterValues, nodata: number | null, lo: number, hi: number): [number, number] | null {
  const stride = Math.max(1, Math.floor(values.length / 100_000));
  const sample: number[] = [];
  for (let i = 0; i < values.length; i += stride) {
    const v = values[i]!;
    if (isValid(v, nodata)) sample.push(v);
  }
  if (sample.length === 0) return null;
  const s = Float64Array.from(sample).sort();
  const at = (q: number): number => s[Math.min(s.length - 1, Math.round(q * (s.length - 1)))]!;
  return [at(lo), at(hi)];
}

/** RGBA pixels: valid cells through `lut` over `range`; nodata and non-finite cells transparent. */
export function colorizeRaster(
  values: RasterValues,
  nodata: number | null,
  range: readonly [number, number],
  lut: ColorLut,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(values.length * 4);
  const [lo, hi] = range;
  const scale = hi > lo ? 256 / (hi - lo) : 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (!isValid(v, nodata)) continue;
    let k = ((v - lo) * scale) | 0;
    k = k < 0 ? 0 : k > 255 ? 255 : k;
    out[i * 4] = lut[k * 3]!;
    out[i * 4 + 1] = lut[k * 3 + 1]!;
    out[i * 4 + 2] = lut[k * 3 + 2]!;
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** Lng, lat corners of a raster: [left-bottom, left-top, right-top, right-bottom]. */
export type Quad = readonly [readonly [number, number], readonly [number, number], readonly [number, number], readonly [number, number]];

export interface CellMesh {
  /** Number of cells (closed quads of 5 vertices each). */
  readonly length: number;
  /** lng, lat, z per vertex. */
  readonly positions: Float64Array;
  /** r, g, b, a per vertex. */
  readonly colors: Uint8Array;
  /** First vertex of each quad. */
  readonly startIndices: Uint32Array;
}

/**
 * Raster cells as draped quads, for a polygon layer. Blocks of `f` x `f`
 * pixels (f chosen so the longer side has at most `maxSide` cells) become one
 * cell with the mean colour of their opaque pixels; fully transparent blocks
 * are skipped. Vertex z = heightAt(lng, lat), so the raster follows the terrain.
 */
export function costmapCells(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  corners: Quad,
  maxSide: number,
  heightAt: (lng: number, lat: number) => number,
): CellMesh {
  const f = Math.max(1, Math.ceil(Math.max(width, height) / maxSide));
  const cols = Math.ceil(width / f);
  const rows = Math.ceil(height / f);
  const [lb, lt, rt, rb] = corners;
  // Lattice of (cols + 1) x (rows + 1) vertices; row 0 is the top of the image.
  const lat3 = new Float64Array((cols + 1) * (rows + 1) * 3);
  for (let j = 0; j <= rows; j++) {
    const v = Math.min(1, (j * f) / height);
    for (let i = 0; i <= cols; i++) {
      const u = Math.min(1, (i * f) / width);
      const lng = (1 - v) * ((1 - u) * lt[0] + u * rt[0]) + v * ((1 - u) * lb[0] + u * rb[0]);
      const la = (1 - v) * ((1 - u) * lt[1] + u * rt[1]) + v * ((1 - u) * lb[1] + u * rb[1]);
      const k = (j * (cols + 1) + i) * 3;
      lat3[k] = lng;
      lat3[k + 1] = la;
      lat3[k + 2] = heightAt(lng, la);
    }
  }
  const cellColor = new Uint8Array(cols * rows * 4);
  let n = 0;
  for (let cj = 0; cj < rows; cj++) {
    for (let ci = 0; ci < cols; ci++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let m = 0;
      for (let y = cj * f; y < Math.min(height, (cj + 1) * f); y++) {
        for (let x = ci * f; x < Math.min(width, (ci + 1) * f); x++) {
          const p = (y * width + x) * 4;
          if (rgba[p + 3]! === 0) continue;
          r += rgba[p]!;
          g += rgba[p + 1]!;
          b += rgba[p + 2]!;
          m++;
        }
      }
      if (m === 0) continue;
      const c = (cj * cols + ci) * 4;
      cellColor[c] = Math.round(r / m);
      cellColor[c + 1] = Math.round(g / m);
      cellColor[c + 2] = Math.round(b / m);
      cellColor[c + 3] = 255;
      n++;
    }
  }
  const positions = new Float64Array(n * 5 * 3);
  const colors = new Uint8Array(n * 5 * 4);
  const startIndices = new Uint32Array(n);
  let q = 0;
  for (let cj = 0; cj < rows; cj++) {
    for (let ci = 0; ci < cols; ci++) {
      const c = (cj * cols + ci) * 4;
      if (cellColor[c + 3] === 0) continue;
      startIndices[q] = q * 5;
      // Counter-clockwise on the map: bottom-left, bottom-right, top-right, top-left, close.
      for (let k = 0; k < 5; k++) {
        const row = k === 2 || k === 3 ? cj : cj + 1;
        const col = k === 1 || k === 2 ? ci + 1 : ci;
        const vtx = (row * (cols + 1) + col) * 3;
        const o = (q * 5 + k) * 3;
        positions[o] = lat3[vtx]!;
        positions[o + 1] = lat3[vtx + 1]!;
        positions[o + 2] = lat3[vtx + 2]!;
        const oc = (q * 5 + k) * 4;
        for (let ch = 0; ch < 4; ch++) colors[oc + ch] = cellColor[c + ch]!;
      }
      q++;
    }
  }
  return { length: n, positions, colors, startIndices };
}
