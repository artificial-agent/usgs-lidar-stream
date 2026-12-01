/**
 * Place search with OpenStreetMap Nominatim, limited to the United States. Pure:
 * URL construction, response parse, and zoom choice. The fetch is in
 * ui/search.ts; the answer cache is in geocode/cache.ts.
 *
 * Usage policy (https://operations.osmfoundation.org/policies/nominatim/):
 * at most one request per second, no search while the user types, and attribution.
 */

export const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';

/** Minimum time between two requests. */
export const MIN_REQUEST_INTERVAL_MS = 1000;

export interface Place {
  readonly label: string;
  /** Nominatim address type: 'city', 'town', 'village', 'county', 'state', 'postcode', ... */
  readonly kind: string;
  readonly lng: number;
  readonly lat: number;
  /** [west, south, east, north] */
  readonly bbox: readonly [number, number, number, number];
}

const ZIP = /^(\d{5})(?:-\d{4})?$/;

/** Request URL for a query, or null for an empty query. A 5-digit (ZIP+4) query searches postal codes. */
export function buildGeocodeUrl(query: string, limit = 5): string | null {
  const q = query.trim().replace(/\s+/g, ' ');
  if (q === '') return null;
  const params = new URLSearchParams({ format: 'jsonv2', countrycodes: 'us', limit: String(limit) });
  const zip = ZIP.exec(q);
  if (zip) params.set('postalcode', zip[1]!);
  else params.set('q', q);
  return `${NOMINATIM_URL}?${params.toString()}`;
}

function num(v: unknown): number {
  return typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
}

/** Valid places from a Nominatim jsonv2 response; malformed entries are skipped. */
export function parseGeocodeResults(json: unknown): Place[] {
  if (!Array.isArray(json)) return [];
  const out: Place[] = [];
  for (const r of json as unknown[]) {
    if (typeof r !== 'object' || r === null) continue;
    const o = r as Record<string, unknown>;
    const lng = num(o.lon);
    const lat = num(o.lat);
    const bb = Array.isArray(o.boundingbox) ? o.boundingbox.map(num) : [];
    // Nominatim order: [south, north, west, east].
    const [s, n, w, e] = bb as [number, number, number, number];
    if (![lng, lat].every(Number.isFinite)) continue;
    const bbox: [number, number, number, number] = bb.length === 4 && bb.every(Number.isFinite) ? [w, s, e, n] : [lng, lat, lng, lat];
    const kind = typeof o.addresstype === 'string' ? o.addresstype : typeof o.type === 'string' ? o.type : 'place';
    const label =
      typeof o.display_name === 'string' ? o.display_name.replace(/, United States$/, '') : `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    out.push({ label, kind, lng, lat, bbox });
  }
  return out;
}

/** Zoom for a postal code: its bounding box from Nominatim is often far too large. */
export const POSTCODE_ZOOM = 13;
/** Highest zoom for a fit to a small place (a village has a small bbox). */
export const MAX_PLACE_ZOOM = 15;

/**
 * Zoom to show a place, given the zoom that fits its bounding box.
 * Postal codes use a fixed zoom at their centre point.
 */
export function placeZoom(p: Place, fitZoom: number): number {
  if (p.kind === 'postcode') return POSTCODE_ZOOM;
  if (!Number.isFinite(fitZoom)) return MAX_PLACE_ZOOM;
  return Math.min(MAX_PLACE_ZOOM, fitZoom);
}

/** True when the place needs a centre-point view instead of a bbox fit. */
export function usesCentre(p: Place): boolean {
  return p.kind === 'postcode' || p.bbox[0] === p.bbox[2] || p.bbox[1] === p.bbox[3];
}

/** A plain word for a Nominatim address type, for the result list. Pure. */
export function placeKindLabel(kind: string): string {
  if (kind === 'postcode') return 'ZIP code';
  if (kind === 'administrative') return 'area';
  return kind.replace(/_/g, ' ');
}
