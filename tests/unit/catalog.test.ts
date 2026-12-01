import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BUCKET_URL,
  CATALOG_FORMAT,
  compareProjects,
  decodeCatalog,
  footprintIntersects,
  isBucketUrl,
  parseAcquisitionYear,
  parseCatalog,
  projectsInView,
} from '../../src/catalog/catalog';
import { lngLatToMercator } from '../../src/geo/mercator';
import type { Bbox } from '../../src/geo/polygon';

describe('parseAcquisitionYear', () => {
  it.each([
    ['USGS_LPC_CO_SoPlatteRiver_Lot5_2013_LAS_2015', 2013],
    ['USGS_LPC_AK_Anchorage_2015_LAS_2017', 2015],
    ['FL_Elgin_2006-2008', 2008],
    ['IL_Johnson-Pulaski_MassacCos_2012-2014', 2014],
    ['CA_SanFrancisco_1_B23', 2023],
    ['AK_EMRI_1_D24', 2024],
    ['CO_DRCOG_2_2020', 2020],
    ['CO_Denver_2008', 2008],
    ['USGS_LPC_TN_Eastern_2_16_B16_Del2_2016_LAS_2017', 2016],
    ['NY_NewYorkCity', null],
  ])('%s -> %s', (name, year) => {
    expect(parseAcquisitionYear(name)).toBe(year);
  });
});

describe('compareProjects', () => {
  it('puts the newest first and projects without a year last', () => {
    const ps = [
      { name: 'A_2010', year: 2010 },
      { name: 'NoYear', year: null },
      { name: 'B_2020', year: 2020 },
      { name: 'C_2015', year: 2015 },
    ];
    expect([...ps].sort(compareProjects).map((p) => p.name)).toEqual(['B_2020', 'C_2015', 'A_2010', 'NoYear']);
  });
  it('is a strict total order for equal years', () => {
    const a = { name: 'X_2020', year: 2020 };
    const b = { name: 'Y_2020', year: 2020 };
    expect(Math.sign(compareProjects(a, b))).toBe(-Math.sign(compareProjects(b, a)));
    expect(compareProjects(a, b)).not.toBe(0);
  });
});

/** Square footprint in lng/lat, as resources.geojson stores it. */
function square(id: number, name: string, w: number, s: number, e: number, n: number): unknown {
  return {
    type: 'Feature',
    properties: { id, name, count: 100, url: `${BUCKET_URL}${name}/ept.json` },
    geometry: {
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [w, s],
            [e, s],
            [e, n],
            [w, n],
            [w, s],
          ],
        ],
      ],
    },
  };
}

const catalog = parseCatalog({
  type: 'FeatureCollection',
  features: [
    square(1, 'Old_2008', -105.1, 39.6, -104.9, 39.8),
    square(2, 'New_2020', -105.0, 39.7, -104.8, 39.9),
    square(3, 'Far_2019', -100.1, 40.0, -100.0, 40.1),
    { type: 'Feature', properties: { id: 4, name: 'Broken' }, geometry: null },
    {
      ...(square(5, 'Elsewhere_2020', -105, 39, -104, 40) as object),
      properties: { id: 5, name: 'Elsewhere_2020', url: 'https://evil.test/x/ept.json' },
    },
    square(6, '<img src=x onerror=alert(1)>', -105, 39, -104, 40),
  ],
});

function boxLngLat(w: number, s: number, e: number, n: number): Bbox {
  const [x0, y0] = lngLatToMercator(w, s);
  const [x1, y1] = lngLatToMercator(e, n);
  return [x0, y0, x1, y1];
}

describe('parseCatalog', () => {
  it('parses footprints into EPSG:3857 and skips malformed or unsafe features', () => {
    expect(catalog.map((p) => p.name)).toEqual(['Old_2008', 'New_2020', 'Far_2019']);
    expect(catalog[0]!.baseUrl).toBe(`${BUCKET_URL}Old_2008`);
    expect(catalog[0]!.year).toBe(2008);
    const [x] = lngLatToMercator(-105.1, 39.6);
    expect(catalog[0]!.bbox[0]).toBeCloseTo(x, 3);
  });
});

describe('isBucketUrl', () => {
  it('accepts only an ept.json directly below the 3DEP bucket', () => {
    expect(isBucketUrl(`${BUCKET_URL}CO_Denver_2008/ept.json`)).toBe(true);
    expect(isBucketUrl(`${BUCKET_URL}../x/ept.json`)).toBe(false);
    expect(isBucketUrl(`${BUCKET_URL}a/b/ept.json`)).toBe(false);
    expect(isBucketUrl('https://s3-us-west-2.amazonaws.com.evil.test/usgs-lidar-public/a/ept.json')).toBe(false);
    // "." and ".." are plain characters to the pattern, but the browser resolves them as path steps.
    expect(isBucketUrl(`${BUCKET_URL}../ept.json`)).toBe(false);
    expect(isBucketUrl(`${BUCKET_URL}./ept.json`)).toBe(false);
    expect(isBucketUrl(`${BUCKET_URL}.hidden/ept.json`)).toBe(false);
  });
});

describe('projectsInView', () => {
  it('returns intersecting projects, newest first, capped', () => {
    const view = boxLngLat(-104.95, 39.75, -104.92, 39.78);
    expect(projectsInView(catalog, view, 10).map((p) => p.name)).toEqual(['New_2020', 'Old_2008']);
    expect(projectsInView(catalog, view, 1).map((p) => p.name)).toEqual(['New_2020']);
  });
  it('uses the polygon, not only its bbox', () => {
    const tri = parseCatalog({
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: { id: 9, name: 'Tri_2020', url: `${BUCKET_URL}Tri_2020/ept.json` },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [0, 0],
                [1, 0],
                [0, 1],
                [0, 0],
              ],
            ],
          },
        },
      ],
    });
    expect(footprintIntersects(tri[0]!, boxLngLat(0.8, 0.8, 0.9, 0.9))).toBe(false);
    expect(footprintIntersects(tri[0]!, boxLngLat(0.1, 0.1, 0.2, 0.2))).toBe(true);
  });
});

// --- Compact index format (scripts/build-catalog.mjs) ---------------------------

const SCALE = 1e5;
type LngLat = readonly [number, number];

/** The ring encoding of scripts/build-catalog.mjs: grid integers, first point then deltas, no closing point. */
function encodeRing(ring: readonly LngLat[]): number[] {
  const pts = ring.map(([x, y]) => [Math.round(x * SCALE), Math.round(y * SCALE)] as const);
  const last = pts.length - 1;
  const open = pts[0]![0] === pts[last]![0] && pts[0]![1] === pts[last]![1] ? pts.slice(0, last) : pts;
  const out: number[] = [];
  let px = 0;
  let py = 0;
  for (const [x, y] of open) {
    out.push(x - px, y - py);
    px = x;
    py = y;
  }
  return out;
}

interface TestProject {
  readonly id: number;
  readonly name: string;
  readonly count: number;
  /** Polygons of closed lng/lat rings: outer ring, then holes. */
  readonly polygons: readonly (readonly (readonly LngLat[])[])[];
}

const compact = (ps: readonly TestProject[]): { format: number; scale: number; source: unknown; projects: unknown[] } => ({
  format: CATALOG_FORMAT,
  scale: SCALE,
  source: { note: 'test' },
  projects: ps.map((p) => [p.id, p.name, p.count, p.polygons.map((poly) => poly.map(encodeRing))]),
});

const geojson = (ps: readonly TestProject[]): unknown => ({
  type: 'FeatureCollection',
  features: ps.map((p) => ({
    type: 'Feature',
    properties: { id: p.id, name: p.name, url: `${BUCKET_URL}${p.name}/ept.json`, count: p.count },
    geometry: { type: 'MultiPolygon', coordinates: p.polygons },
  })),
});

const rect = (w: number, s: number, e: number, n: number): LngLat[] => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];

/** A square with a hole, and an L-shaped second part. */
const WITH_HOLE: TestProject = {
  id: 7,
  name: 'CO_Holes_2016',
  count: 123,
  polygons: [
    [rect(-105.1, 39.6, -104.9, 39.8), rect(-105.02, 39.68, -104.98, 39.72)],
    [
      [
        [-104.8, 39.6],
        [-104.7, 39.6],
        [-104.7, 39.65],
        [-104.75, 39.65],
        [-104.75, 39.7],
        [-104.8, 39.7],
        [-104.8, 39.6],
      ],
    ],
  ],
};

describe('decodeCatalog', () => {
  it('restores the closed rings, the URL and the properties exactly', () => {
    const fc = decodeCatalog(compact([WITH_HOLE]));
    expect(fc.features).toHaveLength(1);
    const f = fc.features[0]!;
    expect(f.properties).toEqual({ id: 7, name: 'CO_Holes_2016', url: `${BUCKET_URL}CO_Holes_2016/ept.json`, count: 123 });
    expect(f.geometry.type).toBe('MultiPolygon');
    // The same values as rounding to 5 decimals, which the GeoJSON index stored.
    const round5 = (v: number): number => Math.round(v * SCALE) / SCALE;
    expect(f.geometry.coordinates).toEqual(WITH_HOLE.polygons.map((poly) => poly.map((r) => r.map(([x, y]) => [round5(x), round5(y)]))));
    for (const ring of f.geometry.coordinates.flat()) expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it('gives the same catalog as the GeoJSON index', () => {
    const ps = [WITH_HOLE, { id: 1, name: 'Old_2008', count: 5, polygons: [[rect(-105.3, 39.5, -104.85, 39.9)]] }];
    expect(parseCatalog(decodeCatalog(compact(ps)))).toEqual(parseCatalog(geojson(ps)));
  });

  it('selects the same projects as the GeoJSON index for every view (no footprint changes)', () => {
    // Deterministic pseudo-random footprints and views around Denver.
    let seed = 42;
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const ps: TestProject[] = [];
    for (let i = 0; i < 40; i++) {
      const cx = -105 + rnd() - 0.5;
      const cy = 39.7 + rnd() - 0.5;
      const n = 5 + Math.floor(rnd() * 12);
      const ring: LngLat[] = [];
      for (let k = 0; k < n; k++) {
        const a = (2 * Math.PI * k) / n;
        const r = 0.05 + rnd() * 0.2;
        ring.push([+(cx + r * Math.cos(a)).toFixed(5), +(cy + r * Math.sin(a)).toFixed(5)]);
      }
      ring.push(ring[0]!);
      ps.push({ id: i, name: `P${i}_${2000 + (i % 20)}`, count: i, polygons: [[ring]] });
    }
    const a = parseCatalog(decodeCatalog(compact(ps)));
    const b = parseCatalog(geojson(ps));
    let hits = 0;
    for (let v = 0; v < 500; v++) {
      const w = -105.6 + rnd() * 1.2;
      const s = 39.1 + rnd() * 1.2;
      const size = 0.002 + rnd() * 0.3;
      const view = boxLngLat(w, s, w + size, s + size);
      const sel = projectsInView(a, view, 24).map((p) => p.id);
      expect(sel).toEqual(projectsInView(b, view, 24).map((p) => p.id));
      hits += sel.length;
    }
    expect(hits).toBeGreaterThan(100);
  });

  it('skips unsafe names and malformed rings, and keeps the rest', () => {
    const doc = compact([WITH_HOLE]);
    const ring = encodeRing(rect(-100, 40, -99.9, 40.1));
    doc.projects.push(
      [8, '..', 1, [[ring]]],
      [9, '<img src=x onerror=alert(1)>', 1, [[ring]]],
      [10, 'Odd_2020', 1, [[ring.slice(1)]]],
      [11, 'Float_2020', 1, [[[...ring.slice(0, -1), 0.5]]]],
      [12, 'Line_2020', 1, [[ring.slice(0, 4)]]],
      [13, 'NoId_2020'],
      ['14', 'StringId_2020', 1, [[ring]]],
      [15, 'Huge_2020', 1, [[[1e12, 0, 1, 0, 0, 1]]]],
      [16, 'BadHole_2020', 1, [[ring, [1, 2, 3]]]],
      [17, 'NoCount_2020', null, [[ring]]],
      'not a row',
    );
    const fc = decodeCatalog(doc);
    expect(fc.features.map((f) => f.properties.name)).toEqual(['CO_Holes_2016', 'BadHole_2020', 'NoCount_2020']);
    expect(fc.features[1]!.geometry.coordinates[0]).toHaveLength(1);
    expect(fc.features[2]!.properties.count).toBe(0);
  });

  it('rejects an unknown format or scale', () => {
    expect(() => decodeCatalog({ type: 'FeatureCollection', features: [] })).toThrow(/format/);
    expect(() => decodeCatalog({ format: CATALOG_FORMAT + 1, scale: SCALE, projects: [] })).toThrow(/format/);
    expect(() => decodeCatalog({ format: CATALOG_FORMAT, scale: 0, projects: [] })).toThrow(/scale/);
    expect(() => decodeCatalog(null)).toThrow(/format/);
  });

  it('parseCatalog also skips the names "." and ".."', () => {
    expect(parseCatalog(geojson([{ id: 1, name: '..', count: 1, polygons: [[rect(0, 0, 1, 1)]] }]))).toEqual([]);
    expect(parseCatalog(geojson([{ id: 1, name: '.', count: 1, polygons: [[rect(0, 0, 1, 1)]] }]))).toEqual([]);
  });
});

describe('public/catalog.json', () => {
  const doc: unknown = JSON.parse(readFileSync(new URL('../../public/catalog.json', import.meta.url), 'utf8'));
  const fc = decodeCatalog(doc);

  it('decodes every project of the pinned source', () => {
    const rows = (doc as { projects: unknown[] }).projects;
    expect(fc.features.length).toBe(rows.length);
    expect(fc.features.length).toBeGreaterThan(2000);
    expect(parseCatalog(fc).length).toBe(rows.length);
  });

  it('agrees with the offline test fixture', () => {
    const fixture = decodeCatalog(JSON.parse(readFileSync(new URL('../fixtures/catalog-denver.json', import.meta.url), 'utf8')));
    const denver = fc.features.find((f) => f.properties.name === 'CO_Denver_2008');
    expect(denver).toEqual(fixture.features[0]);
  });
});
