// Writes the demo overlays to public/samples:
//   trajectory.geojson  a synthetic 2 km off-road track in Pike National Forest, Colorado
//   costmap.tif         a synthetic Float32 costmap in EPSG:32613 (UTM 13N) around it
// The costmap values are a deterministic smooth field, not derived from LiDAR.
// Usage: node scripts/make-samples.mjs
import { writeFileSync } from 'node:fs';
import { writeArrayBuffer } from 'geotiff';
import proj4 from 'proj4';

const utm = '+proj=utm +zone=13 +datum=WGS84 +units=m +no_defs';
const toUtm = proj4('EPSG:4326', utm);
const center = [-105.23, 39.26];
const [cx, cy] = toUtm.forward(center);

// Track: a meandering line with a few switchbacks, 1 vertex every 10 m.
const coords = [];
for (let s = 0; s <= 2000; s += 10) {
  const t = s / 2000;
  const x = cx - 700 + 1400 * t + 120 * Math.sin(t * Math.PI * 6);
  const y = cy - 500 + 900 * t + 160 * Math.sin(t * Math.PI * 3.5) * Math.cos(t * Math.PI * 1.3);
  const [lng, lat] = toUtm.inverse([x, y]);
  coords.push([+lng.toFixed(7), +lat.toFixed(7)]);
}
writeFileSync(
  'public/samples/trajectory.geojson',
  JSON.stringify({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { name: 'Sample track (synthetic)' }, geometry: { type: 'LineString', coordinates: coords } },
    ],
  }),
);

// Costmap: 2.4 km x 2.0 km at 10 m, north-up, top-left origin.
const res = 10;
const width = 240;
const height = 200;
const x0 = cx - (width * res) / 2;
const y0 = cy + (height * res) / 2;
const values = new Float32Array(width * height);
for (let r = 0; r < height; r++) {
  for (let c = 0; c < width; c++) {
    const u = c / width;
    const v = r / height;
    let cost =
      0.5 +
      0.25 * Math.sin(u * 9.1 + 1.3) * Math.cos(v * 7.7 - 0.4) +
      0.15 * Math.sin((u + v) * 23.0) +
      0.1 * Math.cos(u * 41.0 - v * 17.0);
    cost = Math.max(0, Math.min(1, cost));
    // A nodata hole, to show transparency.
    if ((u - 0.8) ** 2 + (v - 0.2) ** 2 < 0.004) cost = -9999;
    values[r * width + c] = cost;
  }
}
const tif = writeArrayBuffer(values, {
  width,
  height,
  SampleFormat: [3],
  BitsPerSample: [32],
  ModelPixelScale: [res, res, 0],
  ModelTiepoint: [0, 0, 0, x0, y0, 0],
  GTModelTypeGeoKey: 1,
  GTRasterTypeGeoKey: 1,
  ProjectedCSTypeGeoKey: 32613,
  GDAL_NODATA: '-9999',
});
writeFileSync('public/samples/costmap.tif', Buffer.from(tif));
console.log(`wrote trajectory (${coords.length} vertices) and costmap ${width}x${height} at UTM ${x0.toFixed(0)}, ${y0.toFixed(0)}`);
