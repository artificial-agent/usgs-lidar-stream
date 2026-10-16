import type { PlacedPoints } from '../color/range';
import type { Bounds3 } from '../ept/types';
import type { Bbox } from '../geo/polygon';

/**
 * Data-driven overlap resolution. Pure functions over typed arrays.
 *
 * Project footprints in resources.geojson can claim more area than the data
 * covers (for example about 1.5 km at the south edge of CO_DRCOG_2_2020), so
 * a footprint mask leaves holes. Instead, a cell of an older node counts as
 * covered when a newer project has loaded points in it at a similar spacing.
 */

/** Point spacing of an EPT node in EPSG:3857 metres: cube width / 2^depth / span. */
export function nodeSpacing(cube: Bounds3, span: number, depth: number): number {
  return (cube[3] - cube[0]) / 2 ** depth / span;
}

/** Cells per side for the occupancy raster of a node: two point spacings per cell. */
export function occupancyRes(span: number): number {
  return Math.max(8, Math.floor(span / 2));
}

/**
 * True when a newer node can contribute to the occupancy of an older node with
 * cell size `cell`: it must sample densely enough to put a point in most
 * cells (spacing <= cell / 2), and not be so fine that it covers only a small
 * part (spacing > cell / 8, also a cost bound).
 */
export function contributes(newerSpacing: number, cell: number): boolean {
  return newerSpacing <= cell / 2 && newerSpacing > cell / 8;
}

/** Marks cells of `bbox` (res x res) that contain at least one source point. */
export function occupancyRaster(sources: readonly PlacedPoints[], bbox: Bbox, res: number): Uint8Array {
  const occ = new Uint8Array(res * res);
  const fx = res / (bbox[2] - bbox[0]);
  const fy = res / (bbox[3] - bbox[1]);
  for (const s of sources) {
    const p = s.positions;
    const inv = 1 / s.groundScale;
    for (let i = 0; i < p.length / 3; i++) {
      const cx = Math.floor((p[i * 3]! * inv + s.originX - bbox[0]) * fx);
      const cy = Math.floor((p[i * 3 + 1]! * inv + s.originY - bbox[1]) * fy);
      if (cx >= 0 && cy >= 0 && cx < res && cy < res) occ[cy * res + cx] = 1;
    }
  }
  return occ;
}

/** Grows marked cells by `r` cells (square neighbourhood); closes sampling gaps in the newer data. */
export function dilate(mask: Uint8Array, res: number, r: number): Uint8Array {
  if (r <= 0) return mask;
  // Separable: a square dilation is a row pass followed by a column pass.
  const rows = new Uint8Array(mask.length);
  for (let y = 0; y < res; y++) {
    const o = y * res;
    for (let x = 0; x < res; x++) {
      let v = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(res - 1, x + r) && !v; k++) v = mask[o + k]!;
      rows[o + x] = v;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let x = 0; x < res; x++) {
    for (let y = 0; y < res; y++) {
      let v = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(res - 1, y + r) && !v; k++) v = rows[k * res + x]!;
      out[y * res + x] = v;
    }
  }
  return out;
}

/**
 * Shrinks marked cells by `r` cells (square neighbourhood): a cell stays
 * marked only when all cells within `r` are marked. Cells outside the raster
 * count as marked, because the newer data can continue past the node edge.
 */
export function erode(mask: Uint8Array, res: number, r: number): Uint8Array {
  if (r <= 0) return mask;
  const rows = new Uint8Array(mask.length);
  for (let y = 0; y < res; y++) {
    const o = y * res;
    for (let x = 0; x < res; x++) {
      let v = 1;
      for (let k = Math.max(0, x - r); k <= Math.min(res - 1, x + r) && v; k++) v = mask[o + k]!;
      rows[o + x] = v;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let x = 0; x < res; x++) {
    for (let y = 0; y < res; y++) {
      let v = 1;
      for (let k = Math.max(0, y - r); k <= Math.min(res - 1, y + r) && v; k++) v = rows[k * res + x]!;
      out[y * res + x] = v;
    }
  }
  return out;
}

/**
 * Cells of an older node to hide under newer data: the newer occupancy with
 * one-cell sampling gaps closed (dilate, then erode), then one more cell of
 * erosion. The older data thus overlaps the newer edge by about one cell;
 * a plain dilation would leave a dark gap along the boundary.
 */
export function hideMask(occupancy: Uint8Array, res: number): Uint8Array {
  return erode(dilate(occupancy, res, 1), res, 2);
}

export function coveredFraction(mask: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < mask.length; i++) n += mask[i]!;
  return mask.length ? n / mask.length : 0;
}

/**
 * Indices of points outside the covered cells, or null when no point is covered.
 * Positions are ground metres from (originX, originY); this undoes that transform.
 */
export function uncoveredIndices(
  positions: Float32Array,
  originX: number,
  originY: number,
  groundScale: number,
  bbox: Bbox,
  res: number,
  mask: Uint8Array,
): Uint32Array | null {
  const n = positions.length / 3;
  const fx = res / ((bbox[2] - bbox[0]) * groundScale);
  const fy = res / ((bbox[3] - bbox[1]) * groundScale);
  const bx = (originX - bbox[0]) * groundScale * fx;
  const by = (originY - bbox[1]) * groundScale * fy;
  const keep = new Uint8Array(n);
  let m = 0;
  for (let i = 0; i < n; i++) {
    let cx = Math.floor(positions[i * 3]! * fx + bx);
    let cy = Math.floor(positions[i * 3 + 1]! * fy + by);
    // Points on the far node edge belong to the last cell.
    cx = cx < 0 ? 0 : cx >= res ? res - 1 : cx;
    cy = cy < 0 ? 0 : cy >= res ? res - 1 : cy;
    if (!mask[cy * res + cx]) {
      keep[i] = 1;
      m++;
    }
  }
  if (m === n) return null;
  const idx = new Uint32Array(m);
  for (let i = 0, j = 0; i < n; i++) if (keep[i]) idx[j++] = i;
  return idx;
}

/** Sorted indices in both lists; a null list means "all indices". */
export function intersectIndices(a: Uint32Array | null, b: Uint32Array | null): Uint32Array | null {
  if (a === null) return b;
  if (b === null) return a;
  const out = new Uint32Array(Math.min(a.length, b.length));
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < a.length && j < b.length) {
    if (a[i]! < b[j]!) i++;
    else if (a[i]! > b[j]!) j++;
    else {
      out[k++] = a[i]!;
      i++;
      j++;
    }
  }
  return out.slice(0, k);
}

/** Occupancy of one node over its own footprint, made once when the node is decoded. */
export interface OccupancyTile {
  readonly bbox: Bbox;
  readonly res: number;
  readonly occ: Uint8Array;
}

/**
 * Union of tiles resampled onto a target grid: each occupied tile cell marks
 * the target cell under its centre. Tiles must have cells no larger than the
 * target cells (see `contributes`), so this leaves no gaps inside covered areas.
 */
export function coverageFromTiles(tiles: readonly OccupancyTile[], bbox: Bbox, res: number): Uint8Array {
  const out = new Uint8Array(res * res);
  const fx = res / (bbox[2] - bbox[0]);
  const fy = res / (bbox[3] - bbox[1]);
  for (const t of tiles) {
    const cw = (t.bbox[2] - t.bbox[0]) / t.res;
    const ch = (t.bbox[3] - t.bbox[1]) / t.res;
    for (let ty = 0; ty < t.res; ty++) {
      const cy = Math.floor((t.bbox[1] + (ty + 0.5) * ch - bbox[1]) * fy);
      if (cy < 0 || cy >= res) continue;
      for (let tx = 0; tx < t.res; tx++) {
        if (!t.occ[ty * t.res + tx]) continue;
        const cx = Math.floor((t.bbox[0] + (tx + 0.5) * cw - bbox[0]) * fx);
        if (cx >= 0 && cx < res) out[cy * res + cx] = 1;
      }
    }
  }
  return out;
}

/** FNV-1a hash of a mask, to detect a changed mask without keeping the old one. */
export function maskHash(mask: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < mask.length; i++) {
    h ^= mask[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
