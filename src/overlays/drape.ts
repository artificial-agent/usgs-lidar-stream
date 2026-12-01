import { latToMercatorY, lngToMercatorX } from '../geo/mercator';
import type { Bbox } from '../geo/polygon';
import type { PlacedPoints } from '../color/range';

/**
 * Height grid from loaded points, used to drape lines on the point cloud. Pure.
 * Cell value: mean z of ground-class (2) points, or the minimum z of all
 * points when the cell has no ground point. NaN where no point fell.
 */
export interface HeightGrid {
  readonly bbox: Bbox;
  readonly nx: number;
  readonly ny: number;
  readonly z: Float32Array;
}

export function buildHeightGrid(nodes: readonly PlacedPoints[], bbox: Bbox, cellSize: number): HeightGrid {
  const nx = Math.max(1, Math.ceil((bbox[2] - bbox[0]) / cellSize));
  const ny = Math.max(1, Math.ceil((bbox[3] - bbox[1]) / cellSize));
  const sum = new Float64Array(nx * ny);
  const cnt = new Uint32Array(nx * ny);
  const min = new Float32Array(nx * ny).fill(Infinity);
  for (const n of nodes) {
    const p = n.positions;
    const inv = 1 / n.groundScale;
    for (let i = 0; i < p.length / 3; i++) {
      const x = p[i * 3]! * inv + n.originX;
      const y = p[i * 3 + 1]! * inv + n.originY;
      const cx = Math.floor((x - bbox[0]) / cellSize);
      const cy = Math.floor((y - bbox[1]) / cellSize);
      if (cx < 0 || cy < 0 || cx >= nx || cy >= ny) continue;
      const c = cy * nx + cx;
      const z = p[i * 3 + 2]!;
      if (n.classification[i] === 2) {
        sum[c]! += z;
        cnt[c]!++;
      }
      if (z < min[c]!) min[c] = z;
    }
  }
  const z = new Float32Array(nx * ny);
  for (let c = 0; c < z.length; c++) z[c] = cnt[c]! > 0 ? sum[c]! / cnt[c]! : Number.isFinite(min[c]!) ? min[c]! : NaN;
  return { bbox, nx, ny, z };
}

/** Fills NaN cells with the mean of their filled 4-neighbours, repeated `iterations` times. */
export function fillHoles(g: HeightGrid, iterations: number): HeightGrid {
  let cur = g.z;
  for (let it = 0; it < iterations; it++) {
    const next = cur.slice();
    let changed = false;
    for (let y = 0; y < g.ny; y++) {
      for (let x = 0; x < g.nx; x++) {
        const c = y * g.nx + x;
        if (!Number.isNaN(cur[c]!)) continue;
        let s = 0;
        let n = 0;
        if (x > 0 && !Number.isNaN(cur[c - 1]!)) {
          s += cur[c - 1]!;
          n++;
        }
        if (x < g.nx - 1 && !Number.isNaN(cur[c + 1]!)) {
          s += cur[c + 1]!;
          n++;
        }
        if (y > 0 && !Number.isNaN(cur[c - g.nx]!)) {
          s += cur[c - g.nx]!;
          n++;
        }
        if (y < g.ny - 1 && !Number.isNaN(cur[c + g.nx]!)) {
          s += cur[c + g.nx]!;
          n++;
        }
        if (n > 0) {
          next[c] = s / n;
          changed = true;
        }
      }
    }
    cur = next;
    if (!changed) break;
  }
  return { ...g, z: cur };
}

/** Bilinear sample at EPSG:3857 (x, y); NaN outside the grid or next to empty cells. */
export function sampleHeight(g: HeightGrid, x: number, y: number): number {
  const cs = (g.bbox[2] - g.bbox[0]) / g.nx;
  const fx = (x - g.bbox[0]) / cs - 0.5;
  const fy = (y - g.bbox[1]) / ((g.bbox[3] - g.bbox[1]) / g.ny) - 0.5;
  const x0 = Math.max(0, Math.min(g.nx - 1, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(g.ny - 1, Math.floor(fy)));
  if (fx < -0.5 || fy < -0.5 || fx > g.nx - 0.5 || fy > g.ny - 0.5) return NaN;
  const x1 = Math.min(g.nx - 1, x0 + 1);
  const y1 = Math.min(g.ny - 1, y0 + 1);
  const tx = Math.max(0, Math.min(1, fx - x0));
  const ty = Math.max(0, Math.min(1, fy - y0));
  const z = g.z;
  const a = z[y0 * g.nx + x0]!;
  const b = z[y0 * g.nx + x1]!;
  const c = z[y1 * g.nx + x0]!;
  const d = z[y1 * g.nx + x1]!;
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/**
 * lng, lat, z for each vertex: grid height plus `offset` metres.
 * Vertices without a height take the last known height (or the next, at the start).
 * Returns null when no vertex has a height.
 */
export function drapeLine(coords: Float64Array, g: HeightGrid, offset: number): Float64Array | null {
  const n = coords.length / 2;
  const out = new Float64Array(n * 3);
  let first = NaN;
  let last = NaN;
  for (let i = 0; i < n; i++) {
    const h = sampleHeight(g, lngToMercatorX(coords[i * 2]!), latToMercatorY(coords[i * 2 + 1]!));
    if (!Number.isNaN(h)) {
      last = h;
      if (Number.isNaN(first)) first = h;
    }
    out[i * 3] = coords[i * 2]!;
    out[i * 3 + 1] = coords[i * 2 + 1]!;
    out[i * 3 + 2] = last + offset;
  }
  if (Number.isNaN(first)) return null;
  for (let i = 0; i < n && Number.isNaN(out[i * 3 + 2]!); i++) out[i * 3 + 2] = first + offset;
  return out;
}
