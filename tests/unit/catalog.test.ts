import { describe, expect, it } from 'vitest';
import { BUCKET_URL, compareProjects, footprintIntersects, isBucketUrl, parseAcquisitionYear, parseCatalog, projectsInView } from '../../src/catalog/catalog';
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
    geometry: { type: 'MultiPolygon', coordinates: [[[[w, s], [e, s], [e, n], [w, n], [w, s]]]] },
  };
}

const catalog = parseCatalog({
  type: 'FeatureCollection',
  features: [
    square(1, 'Old_2008', -105.1, 39.6, -104.9, 39.8),
    square(2, 'New_2020', -105.0, 39.7, -104.8, 39.9),
    square(3, 'Far_2019', -100.1, 40.0, -100.0, 40.1),
    { type: 'Feature', properties: { id: 4, name: 'Broken' }, geometry: null },
    { ...(square(5, 'Elsewhere_2020', -105, 39, -104, 40) as object), properties: { id: 5, name: 'Elsewhere_2020', url: 'https://evil.test/x/ept.json' } },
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
          geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [0, 1], [0, 0]]] },
        },
      ],
    });
    expect(footprintIntersects(tri[0]!, boxLngLat(0.8, 0.8, 0.9, 0.9))).toBe(false);
    expect(footprintIntersects(tri[0]!, boxLngLat(0.1, 0.1, 0.2, 0.2))).toBe(true);
  });
});
