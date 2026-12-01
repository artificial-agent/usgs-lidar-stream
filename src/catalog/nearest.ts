import { pointInPolygon, type Bbox, type Polygon } from '../geo/polygon';

/** The parts of a survey entry that the search reads (EPSG:3857 metres). */
export interface SurveyShape {
  readonly polygons: readonly Polygon[];
  readonly polygonBboxes: readonly Bbox[];
}

export interface NearestSurvey<T> {
  readonly survey: T;
  /** Distance from the query point to the footprint, EPSG:3857 metres; 0 inside. */
  readonly distance: number;
  /** The point of the footprint nearest to the query point (the query point itself when inside). */
  readonly x: number;
  readonly y: number;
}

/** Distance from (x, y) to a box; 0 inside. */
function bboxDistance(b: Bbox, x: number, y: number): number {
  const dx = Math.max(b[0] - x, 0, x - b[2]);
  const dy = Math.max(b[1] - y, 0, y - b[3]);
  return Math.hypot(dx, dy);
}

/** Nearest point to (x, y) on the edges of a polygon (all rings), with its distance. */
function nearestOnPolygon(poly: Polygon, x: number, y: number): [number, number, number] {
  let best: [number, number, number] = [Infinity, x, y];
  for (const r of poly) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ax = r[j * 2]!;
      const ay = r[j * 2 + 1]!;
      const bx = r[i * 2]!;
      const by = r[i * 2 + 1]!;
      const ex = bx - ax;
      const ey = by - ay;
      const len2 = ex * ex + ey * ey;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / len2)) : 0;
      const px = ax + t * ex;
      const py = ay + t * ey;
      const d = Math.hypot(x - px, y - py);
      if (d < best[0]) best = [d, px, py];
    }
  }
  return best;
}

/**
 * The survey whose footprint is nearest to (x, y), or null for an empty list.
 * Pure. Boxes give a lower bound, so most footprints need no edge test.
 */
export function nearestSurvey<T extends SurveyShape>(surveys: readonly T[], x: number, y: number): NearestSurvey<T> | null {
  const parts: { survey: T; poly: Polygon; lower: number }[] = [];
  for (const s of surveys) s.polygons.forEach((poly, i) => parts.push({ survey: s, poly, lower: bboxDistance(s.polygonBboxes[i]!, x, y) }));
  parts.sort((a, b) => a.lower - b.lower);
  let best: NearestSurvey<T> | null = null;
  for (const p of parts) {
    if (best && p.lower >= best.distance) break;
    if (p.lower === 0 && pointInPolygon(p.poly, x, y)) return { survey: p.survey, distance: 0, x, y };
    const [d, px, py] = nearestOnPolygon(p.poly, x, y);
    if (!best || d < best.distance) best = { survey: p.survey, distance: d, x: px, y: py };
  }
  return best;
}
