import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fromArrayBuffer } from 'geotiff';
import { describe, expect, it } from 'vitest';
import { lngLatToMercator, mercatorToLngLat } from '../../src/geo/mercator';
import { buildMagmaLut } from '../../src/color/colormap';
import { colorizeRaster, costmapCells, rasterRange } from '../../src/overlays/costmap';
import { buildHeightGrid, drapeLine, fillHoles, sampleHeight } from '../../src/overlays/drape';
import { extractTrajectories, trajectoriesBounds } from '../../src/overlays/trajectory';
import { proj4DefForEpsg } from '../../src/overlays/loaders';

describe('extractTrajectories', () => {
  it('reads LineString, MultiLineString and point sequences', () => {
    const fc = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { name: 'run' },
          geometry: {
            type: 'LineString',
            coordinates: [
              [0, 0],
              [1, 1],
            ],
          },
        },
        {
          type: 'Feature',
          properties: {},
          geometry: {
            type: 'MultiLineString',
            coordinates: [
              [
                [0, 0],
                [0, 1],
              ],
              [
                [2, 2],
                [3, 3],
              ],
            ],
          },
        },
        { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [5, 5] } },
        { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [6, 6] } },
      ],
    };
    const t = extractTrajectories(fc, 'f');
    expect(t.map((x) => x.name)).toEqual(['run', 'f 2 part 1', 'f 2 part 2', 'f points']);
    expect(Array.from(t[3]!.coords)).toEqual([5, 5, 6, 6]);
    expect(trajectoriesBounds(t)).toEqual([0, 0, 6, 6]);
  });
  it('accepts a bare geometry and rejects junk', () => {
    expect(
      extractTrajectories(
        {
          type: 'LineString',
          coordinates: [
            [0, 0],
            [1, 1],
          ],
        },
        'g',
      ),
    ).toHaveLength(1);
    expect(extractTrajectories({ foo: 1 }, 'g')).toEqual([]);
    expect(extractTrajectories({ type: 'LineString', coordinates: [[0, 0]] }, 'g')).toEqual([]);
  });
});

describe('height grid and drape', () => {
  // One node at the EPSG:3857 origin, ground scale 1: ground at z = 100 on x < 10, z = 200 on x >= 10.
  const n = 400;
  const positions = new Float32Array(n * 3);
  const classification = new Uint8Array(n).fill(2);
  for (let i = 0; i < n; i++) {
    const x = (i % 20) + 0.5;
    const y = Math.floor(i / 20) + 0.5;
    positions.set([x, y, x < 10 ? 100 : 200], i * 3);
  }
  // A tall non-ground point in a cell with ground: the ground mean wins.
  const node = {
    positions: Float32Array.from([...positions, 0.5, 0.5, 900]),
    classification: Uint8Array.from([...classification, 5]),
    originX: 0,
    originY: 0,
    groundScale: 1,
  };
  const grid = buildHeightGrid([node], [0, 0, 20, 20], 1);

  it('averages ground points per cell', () => {
    expect(grid.nx).toBe(20);
    expect(grid.z[0]).toBe(100);
    expect(grid.z[19]).toBe(200);
  });
  it('falls back to the minimum z without ground points', () => {
    const g = buildHeightGrid([{ ...node, classification: new Uint8Array(n + 1).fill(5) }], [0, 0, 20, 20], 1);
    expect(g.z[0]).toBe(100);
  });
  it('fills holes from neighbours', () => {
    const z = Float32Array.from([1, NaN, 3, NaN]);
    const f = fillHoles({ bbox: [0, 0, 4, 1], nx: 4, ny: 1, z }, 4);
    expect(Array.from(f.z)).toEqual([1, 2, 3, 3]);
    expect(Number.isNaN(z[1]!)).toBe(true);
  });
  it('samples bilinearly and returns NaN outside', () => {
    expect(sampleHeight(grid, 5, 5)).toBe(100);
    expect(sampleHeight(grid, 10, 5)).toBe(150);
    expect(Number.isNaN(sampleHeight(grid, 50, 5))).toBe(true);
  });
  it('drapes a line with an offset and carries the last height past the grid', () => {
    const [lngA, latA] = mercatorToLngLat(5, 5);
    const coords = Float64Array.from([lngA, latA, 1, 0]);
    const d = drapeLine(coords, grid, 1.5)!;
    expect(d[2]).toBeCloseTo(101.5, 3);
    expect(d[5]).toBeCloseTo(101.5, 3);
    expect(lngLatToMercator(lngA, latA)[1]).toBeCloseTo(5, 6);
  });
  it('returns null when no vertex has a height', () => {
    expect(drapeLine(Float64Array.from([10, 10, 11, 11]), grid, 0)).toBeNull();
  });
});

describe('costmap colouring', () => {
  const lut = buildMagmaLut();
  it('uses magma: dark for low cost, light for high cost', () => {
    expect(Array.from(lut.subarray(0, 3))).toEqual([0, 0, 4]);
    expect(Array.from(lut.subarray(765, 768))).toEqual([252, 253, 191]);
  });
  it('makes nodata and NaN transparent', () => {
    const rgba = colorizeRaster(Float32Array.from([0, 1, -9999, NaN]), -9999, [0, 1], lut);
    expect([rgba[3], rgba[7], rgba[11], rgba[15]]).toEqual([255, 255, 0, 0]);
    expect(Array.from(rgba.subarray(4, 7))).toEqual([252, 253, 191]);
  });
  it('finds the value range without nodata', () => {
    expect(rasterRange(Float32Array.from([-9999, 0, 0.5, 1]), -9999, 0, 1)).toEqual([0, 1]);
    expect(rasterRange(Float32Array.from([-9999]), -9999, 0, 1)).toBeNull();
  });
  it('knows the supported CRS codes', () => {
    expect(proj4DefForEpsg(32613)).toContain('+zone=13');
    expect(proj4DefForEpsg(32713)).toContain('+south');
    expect(proj4DefForEpsg(26913)).toContain('NAD83');
    expect(proj4DefForEpsg(2232)).toBeNull();
  });
});

describe('costmapCells', () => {
  // 2 x 2 raster: top-left transparent, others opaque; corners lb, lt, rt, rb.
  const rgba = Uint8ClampedArray.from([0, 0, 0, 0, 10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255]);
  const corners = [
    [0, 0],
    [0, 2],
    [2, 2],
    [2, 0],
  ] as const;
  it('makes one closed, draped quad per opaque cell', () => {
    const m = costmapCells(rgba, 2, 2, corners, 256, (lng, lat) => lng + lat);
    expect(m.length).toBe(3);
    expect(Array.from(m.startIndices)).toEqual([0, 5, 10]);
    // First opaque cell: top-right pixel, lng 1..2, lat 1..2.
    const first = Array.from(m.positions.subarray(0, 15));
    expect(first).toEqual([1, 1, 2, 2, 1, 3, 2, 2, 4, 1, 2, 3, 1, 1, 2]);
    expect(Array.from(m.colors.subarray(0, 4))).toEqual([10, 20, 30, 255]);
  });
  it('averages blocks when the raster is larger than maxSide', () => {
    const m = costmapCells(rgba, 2, 2, corners, 1, () => 0);
    expect(m.length).toBe(1);
    expect(Array.from(m.colors.subarray(0, 4))).toEqual([40, 50, 60, 255]);
  });
});

describe('sample costmap file', () => {
  it('is a UTM 13N Float32 GeoTIFF with nodata', async () => {
    const file = fileURLToPath(new URL('../../public/samples/costmap.tif', import.meta.url));
    const buf = readFileSync(file);
    const tiff = await fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const img = await tiff.getImage();
    expect(img.getGeoKeys()?.ProjectedCSTypeGeoKey).toBe(32613);
    expect(img.getGDALNoData()).toBe(-9999);
    expect([img.getWidth(), img.getHeight()]).toEqual([240, 200]);
  });
});
