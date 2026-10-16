// Builds public/catalog.geojson from the hobuinc/usgs-lidar project index at a pinned commit.
//
//   node scripts/build-catalog.mjs [git-ref]
//
// The output keeps only the fields the viewer reads (id, name, url, count),
// drops features with an unsafe name or a URL outside the 3DEP bucket, and
// simplifies the footprints (Douglas-Peucker, about 15 m) with coordinates
// rounded to 5 decimals (about 1 m). The viewer serves the file itself, so it
// does not depend on GitHub at run time.
import { writeFileSync } from 'node:fs';

const REF = process.argv[2] ?? '89b11aec74a6578ad7ce597b9d4eab1652363936';
const SOURCE = `https://raw.githubusercontent.com/hobuinc/usgs-lidar/${REF}/boundaries/resources.geojson`;
const OUT = new URL('../public/catalog.geojson', import.meta.url);
const BUCKET = 'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/';
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,120}$/;
const SAFE_URL = /^https:\/\/s3-us-west-2\.amazonaws\.com\/usgs-lidar-public\/[A-Za-z0-9_.-]+\/ept\.json$/;
const TOLERANCE_DEG = 0.00015;

const round = (v) => Math.round(v * 1e5) / 1e5;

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

/** Simplified closed ring, or null when it collapses below a triangle. */
function simplifyRing(ring) {
  if (!Array.isArray(ring) || ring.length < 4) return null;
  // Split the ring at its farthest point from the start, so that DP works on two open lines.
  let far = 1;
  for (let k = 1; k < ring.length - 1; k++) {
    if (Math.hypot(ring[k][0] - ring[0][0], ring[k][1] - ring[0][1]) > Math.hypot(ring[far][0] - ring[0][0], ring[far][1] - ring[0][1])) far = k;
  }
  const a = simplifyLine(ring.slice(0, far + 1), TOLERANCE_DEG);
  const b = simplifyLine(ring.slice(far), TOLERANCE_DEG);
  const out = [...a, ...b.slice(1)].map(([x, y]) => [round(x), round(y)]);
  return out.length >= 4 ? out : null;
}

/** Simplified polygon; null when its outer ring collapses (holes that collapse are dropped). */
function simplifyPolygon(poly) {
  const outer = simplifyRing(poly[0]);
  if (!outer) return null;
  return [outer, ...poly.slice(1).map(simplifyRing).filter((r) => r !== null)];
}

const res = await fetch(SOURCE);
if (!res.ok) throw new Error(`HTTP ${res.status} for ${SOURCE}`);
const src = await res.json();
let skipped = 0;
let vertsIn = 0;
let vertsOut = 0;
const features = [];
for (const f of src.features) {
  const p = f.properties ?? {};
  const g = f.geometry;
  if (typeof p.name !== 'string' || typeof p.url !== 'string' || typeof p.id !== 'number' || !SAFE_NAME.test(p.name) || !SAFE_URL.test(p.url) || !g) {
    skipped++;
    continue;
  }
  const polys = g.type === 'MultiPolygon' ? g.coordinates : g.type === 'Polygon' ? [g.coordinates] : [];
  const out = [];
  for (const poly of polys) {
    for (const r of poly) vertsIn += r.length;
    const s = simplifyPolygon(poly);
    if (s) {
      out.push(s);
      for (const r of s) vertsOut += r.length;
    }
  }
  if (out.length === 0) {
    skipped++;
    continue;
  }
  features.push({ type: 'Feature', properties: { id: p.id, name: p.name, url: p.url, count: typeof p.count === 'number' ? p.count : 0 }, geometry: { type: 'MultiPolygon', coordinates: out } });
}
const doc = { type: 'FeatureCollection', source: { url: SOURCE, ref: REF, built: new Date().toISOString().slice(0, 10) }, features };
const text = JSON.stringify(doc);
writeFileSync(OUT, text);
console.log(`catalog: ${features.length} projects, ${skipped} skipped, vertices ${vertsIn} -> ${vertsOut}, ${(text.length / 1e6).toFixed(2)} MB`);
