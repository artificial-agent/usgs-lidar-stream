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

/** Project name: a plain identifier, so it is safe in a URL path and in a label. */
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,120}$/;

/** True when a catalog URL points to a project in the 3DEP bucket. */
export function isBucketUrl(url: string): boolean {
  if (!url.startsWith(BUCKET_URL)) return false;
  const rest = url.slice(BUCKET_URL.length);
  return /^[A-Za-z0-9_.-]+\/ept\.json$/.test(rest);
}

/**
 * Parses resources.geojson. Features with malformed geometry, an unsafe
 * name, or a URL outside the 3DEP bucket are skipped.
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
