// Builds public/catalog.json from the hobuinc/usgs-lidar project index at a pinned commit.
//
//   node scripts/build-catalog.mjs [git-ref]
//
// The output keeps only the fields the viewer reads (id, name, count) and drops
// features with an unsafe name or a URL other than <bucket>/<name>/ept.json, so
// the viewer derives the URL from the name. It simplifies the footprints
// (Douglas-Peucker, about 15 m) and rounds the coordinates to 5 decimals
// (about 1 m). The viewer serves the file itself, so it does not depend on
// GitHub at run time.
//
// Format (src/catalog/catalog.ts, decodeCatalog, reads it):
//   { "format": 1, "scale": 100000, "source": {...},
//     "projects": [[id, name, count, [polygon, ...]], ...] }
// A polygon is a list of rings (outer ring, then holes). A ring is a flat list
// of integers (degrees x scale): the first point, then the difference from the
// previous point for each further point. The closing point is not stored.
// With the same coordinates, the file is 2.3 times smaller than GeoJSON (2 times after gzip).
import { writeFileSync } from 'node:fs';

const REF = process.argv[2] ?? '89b11aec74a6578ad7ce597b9d4eab1652363936';
const SOURCE = `https://raw.githubusercontent.com/hobuinc/usgs-lidar/${REF}/boundaries/resources.geojson`;
const OUT = new URL('../public/catalog.json', import.meta.url);
const BUCKET = 'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/';
const FORMAT = 1;
const SCALE = 1e5;
// Starts with a letter or digit, so that "." and ".." cannot leave the bucket directory.
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/;
const SAFE_URL = /^https:\/\/s3-us-west-2\.amazonaws\.com\/usgs-lidar-public\/[A-Za-z0-9][A-Za-z0-9_.-]*\/ept\.json$/;
const TOLERANCE_DEG = 0.00015;

/** Coordinate as an integer on the output grid (5 decimals). */
const toGrid = (v) => Math.round(v * SCALE);

function perpDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Douglas-Peucker on an open polyline; iterative, so long rings do not overflow the stack. */
function simplifyLine(pts, tol) {
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    let best = -1;
    let dmax = tol;
    for (let k = i + 1; k < j; k++) {
      const d = perpDist(pts[k], pts[i], pts[j]);
      if (d > dmax) {
        dmax = d;
        best = k;
      }
    }
    if (best >= 0) {
      keep[best] = 1;
      stack.push([i, best], [best, j]);
    }
  }
  return pts.filter((_, k) => keep[k]);
}

/** Simplified closed ring on the integer grid, or null when it collapses below a triangle. */
function simplifyRing(ring) {
  if (!Array.isArray(ring) || ring.length < 4) return null;
  // Split the ring at its farthest point from the start, so that DP works on two open lines.
  let far = 1;
  for (let k = 1; k < ring.length - 1; k++) {
    if (Math.hypot(ring[k][0] - ring[0][0], ring[k][1] - ring[0][1]) > Math.hypot(ring[far][0] - ring[0][0], ring[far][1] - ring[0][1]))
      far = k;
  }
  const a = simplifyLine(ring.slice(0, far + 1), TOLERANCE_DEG);
  const b = simplifyLine(ring.slice(far), TOLERANCE_DEG);
  const out = [...a, ...b.slice(1)].map(([x, y]) => [toGrid(x), toGrid(y)]);
  return out.length >= 4 ? out : null;
}

/** Simplified polygon; null when its outer ring collapses (holes that collapse are dropped). */
function simplifyPolygon(poly) {
  const outer = simplifyRing(poly[0]);
  if (!outer) return null;
  return [
    outer,
    ...poly
      .slice(1)
      .map(simplifyRing)
      .filter((r) => r !== null),
  ];
}

/** A closed ring of grid points as the first point followed by deltas, without the closing point. */
function encodeRing(ring) {
  const last = ring.length - 1;
  const open = ring[0][0] === ring[last][0] && ring[0][1] === ring[last][1] ? ring.slice(0, last) : ring;
  const out = [];
  let px = 0;
  let py = 0;
  for (const [x, y] of open) {
    out.push(x - px, y - py);
    px = x;
    py = y;
  }
  return out;
}

const res = await fetch(SOURCE);
if (!res.ok) throw new Error(`HTTP ${res.status} for ${SOURCE}`);
const src = await res.json();
let skipped = 0;
let vertsIn = 0;
let vertsOut = 0;
const projects = [];
for (const f of src.features) {
  const p = f.properties ?? {};
  const g = f.geometry;
  if (
    typeof p.name !== 'string' ||
    typeof p.url !== 'string' ||
    typeof p.id !== 'number' ||
    !SAFE_NAME.test(p.name) ||
    !SAFE_URL.test(p.url) ||
    p.url !== `${BUCKET}${p.name}/ept.json` ||
    !g
  ) {
    skipped++;
    continue;
  }
  const polys = g.type === 'MultiPolygon' ? g.coordinates : g.type === 'Polygon' ? [g.coordinates] : [];
  const out = [];
  for (const poly of polys) {
    for (const r of poly) vertsIn += r.length;
    const s = simplifyPolygon(poly);
    if (s) {
      out.push(s.map(encodeRing));
      for (const r of s) vertsOut += r.length;
    }
  }
  if (out.length === 0) {
    skipped++;
    continue;
  }
  projects.push([p.id, p.name, typeof p.count === 'number' ? p.count : 0, out]);
}
const doc = { format: FORMAT, scale: SCALE, source: { url: SOURCE, ref: REF, built: new Date().toISOString().slice(0, 10) }, projects };
const text = JSON.stringify(doc);
writeFileSync(OUT, text);
console.log(
  `catalog: ${projects.length} projects, ${skipped} skipped, vertices ${vertsIn} -> ${vertsOut}, ${(text.length / 1e6).toFixed(2)} MB`,
);
