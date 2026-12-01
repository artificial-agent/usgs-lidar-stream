import { describe, expect, it } from 'vitest';
import { pointInPolygon, polygonIntersectsBbox, type Polygon } from '../../src/geo/polygon';
import {
  contributes,
  coverageFromTiles,
  coveredFraction,
  dilate,
  erode,
  hideMask,
  intersectIndices,
  maskHash,
  nodeSpacing,
  occupancyRaster,
  occupancyRes,
  uncoveredIndices,
} from '../../src/overlap/occupancy';

const rect = (x0: number, y0: number, x1: number, y1: number): Polygon => [Float64Array.from([x0, y0, x1, y0, x1, y1, x0, y1, x0, y0])];

describe('polygon helpers', () => {
  const donut: Polygon = [...rect(0, 0, 10, 10), ...rect(3, 3, 7, 7)];
  it('respects holes', () => {
    expect(pointInPolygon(donut, 1, 1)).toBe(true);
    expect(pointInPolygon(donut, 5, 5)).toBe(false);
    expect(pointInPolygon(donut, 11, 5)).toBe(false);
  });
  it('detects box intersection for crossing, containing and disjoint cases', () => {
    const p = rect(0, 0, 10, 10);
    expect(polygonIntersectsBbox(p, [9, 9, 20, 20])).toBe(true);
    expect(polygonIntersectsBbox(p, [2, 2, 3, 3])).toBe(true);
    expect(polygonIntersectsBbox(p, [-5, -5, 15, 15])).toBe(true);
    expect(polygonIntersectsBbox(p, [-5, 4, 15, 6])).toBe(true);
    expect(polygonIntersectsBbox(p, [11, 11, 12, 12])).toBe(false);
  });
});

/** Placed points from EPSG:3857 x, y pairs (origin 0, ground scale 1). */
function src(xy: number[][], groundScale = 1, originX = 0, originY = 0) {
  const positions = new Float32Array(xy.length * 3);
  xy.forEach(([x, y], i) => positions.set([(x! - originX) * groundScale, (y! - originY) * groundScale, 0], i * 3));
  return { positions, classification: new Uint8Array(xy.length), originX, originY, groundScale };
}

describe('spacing rules', () => {
  it('computes node spacing and raster size', () => {
    expect(nodeSpacing([0, 0, 0, 1024, 1024, 1024], 128, 3)).toBe(1);
    expect(occupancyRes(128)).toBe(64);
    expect(occupancyRes(8)).toBe(8);
  });
  it('accepts newer nodes between one eighth and one half of the cell size', () => {
    expect(contributes(1, 2)).toBe(true);
    expect(contributes(0.3, 2)).toBe(true);
    expect(contributes(1.5, 2)).toBe(false);
    expect(contributes(0.2, 2)).toBe(false);
  });
});

describe('occupancyRaster', () => {
  it('marks cells with points and ignores points outside the box', () => {
    const occ = occupancyRaster(
      [
        src([
          [0.5, 0.5],
          [3.5, 1.5],
          [9, 9],
        ]),
      ],
      [0, 0, 4, 4],
      4,
    );
    expect(Array.from(occ)).toEqual([1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
  it('undoes the ground scale and origin of the source', () => {
    const occ = occupancyRaster([src([[2.5, 0.5]], 0.5, 100, 100)], [0, 0, 4, 4], 4);
    expect(occ[2]).toBe(1);
  });
});

describe('erode and hideMask', () => {
  // 7 x 7: newer data on the left 4 columns, with a one-cell sampling gap at (1, 3).
  const res = 7;
  const occ = new Uint8Array(res * res);
  for (let y = 0; y < res; y++) for (let x = 0; x < 4; x++) occ[y * res + x] = 1;
  occ[3 * res + 1] = 0;
  const row = (m: Uint8Array, y: number): number[] => Array.from(m.subarray(y * res, y * res + res));

  it('treats cells outside the raster as marked', () => {
    expect(row(erode(new Uint8Array(res * res).fill(1), res, 2), 0)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });
  it('fills the sampling gap and keeps older data one cell inside the newer edge', () => {
    const m = hideMask(occ, res);
    expect(row(m, 3)).toEqual([1, 1, 1, 0, 0, 0, 0]);
    expect(row(m, 0)).toEqual([1, 1, 1, 0, 0, 0, 0]);
  });
  it('never hides older data past the newer edge (no gap)', () => {
    const m = hideMask(occ, res);
    for (let i = 0; i < m.length; i++) if (m[i]) expect(occ[i] || i % res < 4).toBeTruthy();
  });
});

describe('dilate', () => {
  it('grows marks by r cells and keeps the input unchanged', () => {
    const m = new Uint8Array(25);
    m[12] = 1;
    const d = dilate(m, 5, 1);
    expect(coveredFraction(d)).toBeCloseTo(9 / 25);
    expect(coveredFraction(m)).toBeCloseTo(1 / 25);
    expect(dilate(m, 5, 0)).toBe(m);
  });
});

describe('uncoveredIndices', () => {
  // Node box [100, 200, 108, 208]; left half covered.
  const bbox = [100, 200, 108, 208] as const;
  const mask = new Uint8Array(64);
  for (let r = 0; r < 8; r++) mask.fill(1, r * 8, r * 8 + 4);
  // Positions: ground metres from origin (104, 204), ground scale 0.5.
  const positions = Float32Array.from([-1, 0, 0, 1, 0, 0, -2, -2, 0, 2, 2, 0]);
  it('keeps points in uncovered cells', () => {
    expect(Array.from(uncoveredIndices(positions, 104, 204, 0.5, bbox, 8, mask)!)).toEqual([1, 3]);
  });
  it('returns null when nothing is covered', () => {
    expect(uncoveredIndices(positions, 104, 204, 0.5, bbox, 8, new Uint8Array(64))).toBeNull();
  });
});

describe('intersectIndices', () => {
  it('treats null as all indices', () => {
    const a = Uint32Array.from([1, 3, 5, 7]);
    expect(intersectIndices(null, null)).toBeNull();
    expect(intersectIndices(a, null)).toBe(a);
    expect(Array.from(intersectIndices(a, Uint32Array.from([0, 3, 7, 8]))!)).toEqual([3, 7]);
  });
});

describe('coverageFromTiles', () => {
  it('resamples finer tiles onto the target grid', () => {
    // Tile over [0, 0, 4, 4] at 4 x 4, left column occupied; target [0, 0, 4, 4] at 2 x 2.
    const occ = new Uint8Array(16);
    for (let r = 0; r < 4; r++) occ[r * 4] = 1;
    const out = coverageFromTiles([{ bbox: [0, 0, 4, 4], res: 4, occ }], [0, 0, 4, 4], 2);
    expect(Array.from(out)).toEqual([1, 0, 1, 0]);
  });
  it('ignores tile cells outside the target', () => {
    const occ = new Uint8Array(4).fill(1);
    expect(Array.from(coverageFromTiles([{ bbox: [10, 10, 12, 12], res: 2, occ }], [0, 0, 4, 4], 2))).toEqual([0, 0, 0, 0]);
  });
  it('hashes masks by content', () => {
    expect(maskHash(Uint8Array.from([1, 0]))).toBe(maskHash(Uint8Array.from([1, 0])));
    expect(maskHash(Uint8Array.from([1, 0]))).not.toBe(maskHash(Uint8Array.from([0, 1])));
  });
});
