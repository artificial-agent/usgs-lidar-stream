import { lngLatToMercator } from '../geo/mercator';
import { bboxIntersects, bboxOfRings, polygonIntersectsBbox, type Bbox, type Polygon } from '../geo/polygon';
import { isRecord } from '../util/guards';

/** One 3DEP EPT project from the hobuinc/usgs-lidar resources.geojson index. */
export interface ProjectEntry {
  readonly id: number;
  readonly name: string;
  /** URL of the project directory (no trailing slash). */
  readonly baseUrl: string;
  readonly pointCount: number;
  /** Acquisition year parsed from the name, or null when the name has none. */
  readonly year: number | null;
  /** Footprint in EPSG:3857 metres. */
  readonly polygons: readonly Polygon[];
  readonly polygonBboxes: readonly Bbox[];
  readonly bbox: Bbox;
}

export type Catalog = readonly ProjectEntry[];

/**
 * Acquisition year from a 3DEP project name.
 * - `USGS_LPC_CO_SoPlatteRiver_Lot5_2013_LAS_2015`: the year before `_LAS_` (2013); the second is the processing year.
 * - `FL_Elgin_2006-2008`: the last year of the range.
 * - `CA_SanFrancisco_1_B23`: USGS work-unit suffix, letter A-D then a 2-digit fiscal year (2023).
 * - Otherwise the first 4-digit year (19xx or 20xx) between separators.
 */
export function parseAcquisitionYear(name: string): number | null {
  const las = /((?:19|20)\d\d)_LAS_(?:19|20)\d\d/.exec(name);
  if (las) return Number(las[1]);
  const range = /(?:19|20)\d\d-((?:19|20)\d\d)/.exec(name);
  if (range) return Number(range[1]);
  const workUnit = /_[A-D](\d\d)$/.exec(name);
  if (workUnit) return 2000 + Number(workUnit[1]);
  const plain = /(?:^|[_-])((?:19|20)\d\d)(?=$|[_-])/.exec(name);
  if (plain) return Number(plain[1]);
  const any = /((?:19|20)\d\d)/.exec(name);
  return any ? Number(any[1]) : null;
}

/**
 * Strict priority order for overlapping projects: newest acquisition first,
 * projects without a year last, then by name so the order is total.
 * Returns a negative number when `a` wins.
 */
export function compareProjects(a: Pick<ProjectEntry, 'year' | 'name'>, b: Pick<ProjectEntry, 'year' | 'name'>): number {
  const ya = a.year ?? -1;
  const yb = b.year ?? -1;
  if (ya !== yb) return yb - ya;
  return a.name < b.name ? 1 : a.name > b.name ? -1 : 0;
}

function toRing(coords: unknown): Float64Array | null {
  if (!Array.isArray(coords) || coords.length < 3) return null;
  const out = new Float64Array(coords.length * 2);
  for (let i = 0; i < coords.length; i++) {
    const c: unknown = coords[i];
    if (!Array.isArray(c) || typeof c[0] !== 'number' || typeof c[1] !== 'number') return null;
    // Clamp latitude so Mercator stays finite.
    const [x, y] = lngLatToMercator(c[0], Math.max(-85, Math.min(85, c[1])));
    out[i * 2] = x;
    out[i * 2 + 1] = y;
  }
  return out;
}

/** The public 3DEP EPT bucket. The viewer fetches project data only below this prefix. */
export const BUCKET_URL = 'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/';

/**
 * Project name: a plain identifier, so it is safe in a URL path and in a label.
 * It starts with a letter or digit, so that "." and ".." cannot leave the bucket directory.
 */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;

/** True when a catalog URL points to a project in the 3DEP bucket. */
export function isBucketUrl(url: string): boolean {
  if (!url.startsWith(BUCKET_URL)) return false;
  const rest = url.slice(BUCKET_URL.length);
  return /^[A-Za-z0-9][A-Za-z0-9_.-]*\/ept\.json$/.test(rest);
}

/** Version of the compact index format that scripts/build-catalog.mjs writes. */
export const CATALOG_FORMAT = 1;

/** One project footprint as GeoJSON (lng/lat), as decodeCatalog returns it. */
export interface CatalogFeature {
  readonly type: 'Feature';
  readonly properties: { readonly id: number; readonly name: string; readonly url: string; readonly count: number };
  readonly geometry: { readonly type: 'MultiPolygon'; readonly coordinates: number[][][][] };
}

/**
 * One ring of the compact format: integers (degrees x scale), the first point
 * and then the difference from the previous point; the closing point is not
 * stored. Returns the closed ring in degrees, or null when it is malformed.
 */
function decodeRing(enc: unknown, scale: number): number[][] | null {
  if (!Array.isArray(enc) || enc.length < 6 || enc.length % 2 !== 0) return null;
  const out: number[][] = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < enc.length; i += 2) {
    const dx: unknown = enc[i];
    const dy: unknown = enc[i + 1];
    if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) return null;
    x += dx as number;
    y += dy as number;
    const lng = x / scale;
    const lat = y / scale;
    // A ring that crosses the antimeridian can continue past +-180 degrees.
    if (!(Math.abs(lng) <= 360 && Math.abs(lat) <= 90)) return null;
    out.push([lng, lat]);
  }
  out.push([out[0]![0]!, out[0]![1]!]);
  return out;
}

/**
 * Reads the compact project index of scripts/build-catalog.mjs and returns it
 * as a GeoJSON FeatureCollection, for parseCatalog and the outline layer. The
 * URL of a project is `<bucket>/<name>/ept.json`. Rows with a malformed field
 * or an unsafe name are skipped; a polygon whose outer ring is malformed is skipped.
 */
export function decodeCatalog(json: unknown): { readonly type: 'FeatureCollection'; readonly features: readonly CatalogFeature[] } {
  if (!isRecord(json) || json.format !== CATALOG_FORMAT || !Array.isArray(json.projects)) throw new Error('catalog: unknown index format');
  const scale = json.scale;
  if (typeof scale !== 'number' || !(scale >= 1 && scale <= 1e9)) throw new Error('catalog: bad scale');
  const features: CatalogFeature[] = [];
  for (const row of json.projects as unknown[]) {
    if (!Array.isArray(row)) continue;
    const [id, name, count, polys] = row as unknown[];
    if (typeof id !== 'number' || typeof name !== 'string' || !SAFE_NAME.test(name) || !Array.isArray(polys)) continue;
    const coordinates: number[][][][] = [];
    for (const poly of polys as unknown[]) {
      if (!Array.isArray(poly)) continue;
      const outer = decodeRing(poly[0], scale);
      if (!outer) continue;
      const holes = poly
        .slice(1)
        .map((r) => decodeRing(r, scale))
        .filter((r): r is number[][] => r !== null);
      coordinates.push([outer, ...holes]);
    }
    if (coordinates.length === 0) continue;
    features.push({
      type: 'Feature',
      properties: { id, name, url: `${BUCKET_URL}${name}/ept.json`, count: typeof count === 'number' ? count : 0 },
      geometry: { type: 'MultiPolygon', coordinates },
    });
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Parses the project index as GeoJSON (resources.geojson, or the output of
 * decodeCatalog). Features with malformed geometry, an unsafe name, or a URL
 * outside the 3DEP bucket are skipped.
 */
export function parseCatalog(json: unknown): Catalog {
  if (!isRecord(json) || !Array.isArray(json.features)) throw new Error('catalog: not a FeatureCollection');
  const out: ProjectEntry[] = [];
  for (const f of json.features as unknown[]) {
    if (!isRecord(f) || !isRecord(f.properties) || !isRecord(f.geometry)) continue;
    const p = f.properties;
    const g = f.geometry;
    if (typeof p.name !== 'string' || typeof p.url !== 'string' || typeof p.id !== 'number') continue;
    if (!SAFE_NAME.test(p.name) || !isBucketUrl(p.url)) continue;
    const rawPolys = g.type === 'MultiPolygon' ? g.coordinates : g.type === 'Polygon' ? [g.coordinates] : null;
    if (!Array.isArray(rawPolys)) continue;
    const polygons: Polygon[] = [];
    for (const rp of rawPolys as unknown[]) {
      if (!Array.isArray(rp)) continue;
      const rings = rp.map(toRing).filter((r): r is Float64Array => r !== null);
      if (rings.length > 0) polygons.push(rings);
    }
    if (polygons.length === 0) continue;
    const polygonBboxes = polygons.map((poly) => bboxOfRings(poly));
    out.push({
      id: p.id,
      name: p.name,
      baseUrl: p.url.replace(/\/ept\.json$/, ''),
      pointCount: typeof p.count === 'number' ? p.count : 0,
      year: parseAcquisitionYear(p.name),
      polygons,
      polygonBboxes,
      bbox: bboxOfRings(polygons.flat()),
    });
  }
  return out;
}

/** True when any polygon of the project footprint shares a point with the box. */
export function footprintIntersects(p: ProjectEntry, b: Bbox): boolean {
  if (!bboxIntersects(p.bbox, b)) return false;
  return p.polygons.some((poly, i) => polygonIntersectsBbox(poly, b, p.polygonBboxes[i]));
}

/** Projects whose footprint intersects the view, in priority order, at most `max`. */
export function projectsInView(catalog: Catalog, view: Bbox, max: number): ProjectEntry[] {
  return catalog
    .filter((p) => footprintIntersects(p, view))
    .sort(compareProjects)
    .slice(0, max);
}
