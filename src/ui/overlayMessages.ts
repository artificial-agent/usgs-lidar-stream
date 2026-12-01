/** Plain messages for the "Your data" files: load errors and coverage warnings. Pure. */
import { lngLatToMercator } from '../geo/mercator';
import { bboxIntersects, type Bbox } from '../geo/polygon';

export type OverlayKind = 'trajectory' | 'costmap';

/** [west, south, east, north] in degrees. */
export type LngLatBox = readonly [number, number, number, number];

/** Message for an overlay file that did not load. Technical detail stays out; the console has it. */
export function overlayErrorMessage(kind: OverlayKind, fileName: string, err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (kind === 'costmap') {
    if (/is not supported/.test(raw))
      return `Could not use ${fileName}: its map projection is not supported. Save it in latitude and longitude, Web Mercator or UTM.`;
    if (/no valid cells/.test(raw)) return `Could not use ${fileName}: it has no valid values.`;
    return `Could not read ${fileName}: it is not a valid GeoTIFF file.`;
  }
  return `Could not read ${fileName}: it is not a valid GeoJSON, KML or GPX file.`;
}

/** Message for a valid file without a line. */
export function noLinesMessage(fileName: string): string {
  return `Could not use ${fileName}: it has no line. A GPS track needs a line, a route or a list of points.`;
}

/** Message when the overlay reader code does not load (for example, offline). */
export const READER_FAILED = 'Could not open the file reader. Check the internet connection and try again.';

/** The corners of a raster as a box. */
export function boxOfCorners(corners: readonly (readonly [number, number])[]): LngLatBox {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (const [lng, lat] of corners) {
    w = Math.min(w, lng);
    s = Math.min(s, lat);
    e = Math.max(e, lng);
    n = Math.max(n, lat);
  }
  return [w, s, e, n];
}

/** True when the box meets none of the survey boxes (EPSG:3857 metres, as in the catalog). */
export function outsideAllSurveys(box: LngLatBox, surveyBoxes: Iterable<Bbox>): boolean {
  const clampLat = (lat: number): number => Math.max(-85, Math.min(85, lat));
  const [x0, y0] = lngLatToMercator(box[0], clampLat(box[1]));
  const [x1, y1] = lngLatToMercator(box[2], clampLat(box[3]));
  const b: Bbox = [x0, y0, x1, y1];
  for (const s of surveyBoxes) if (bboxIntersects(s, b)) return false;
  return true;
}

/** Warning for an overlay outside all LiDAR surveys: it has no 3D ground to lie on. */
export function outsideMessage(kind: OverlayKind, fileName: string): string {
  const what = kind === 'trajectory' ? 'track' : 'cost map';
  return `No LiDAR survey covers ${fileName}. The ${what} shows on flat ground.`;
}
