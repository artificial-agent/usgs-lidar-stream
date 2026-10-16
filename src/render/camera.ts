import type { WebMercatorViewport } from '@deck.gl/core';
import { EARTH_RADIUS } from '../geo/mercator';
import type { Bbox } from '../geo/polygon';
import type { CameraState } from '../lod/select';

/** deck.gl common-space units per EPSG:3857 metre (512 units = one world). */
const S = 512 / (2 * Math.PI * EARTH_RADIUS);

function mul4(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let v = 0;
      for (let k = 0; k < 4; k++) v += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = v;
    }
  }
  return out;
}

/**
 * Scene-space camera for node selection, from a deck.gl viewport.
 * Scene -> deck common space is common = S * scene + (256, 256, 0) on all axes,
 * because deck's z unit at the view latitude is S / cos(lat) per metre and
 * scene z already carries the 1 / cos(lat) factor (CameraState.zScale).
 */
export function cameraFromViewport(vp: WebMercatorViewport, zShift: number): CameraState {
  const sceneToCommon = [S, 0, 0, 0, 0, S, 0, 0, 0, 0, S, 0, 256, 256, 0, 1];
  const c = vp.cameraPosition;
  return {
    viewProj: mul4(vp.viewProjectionMatrix, sceneToCommon),
    position: [(c[0]! - 256) / S, (c[1]! - 256) / S, c[2]! / S],
    focalPx: (vp.projectionMatrix[5]! * vp.height) / 2,
    zShift,
    zScale: 1 / Math.cos((vp.latitude * Math.PI) / 180),
  };
}

/** EPSG:3857 box around the visible ground, from the four screen corners. */
export function viewBboxMercator(vp: WebMercatorViewport): Bbox {
  // With pitch, the top corners can be above the horizon; unproject clamps them far away,
  // so the box is limited to a few view widths around the centre.
  const pts = [
    [0, 0],
    [vp.width, 0],
    [0, vp.height],
    [vp.width, vp.height],
  ].map((p) => vp.unproject(p as [number, number]));
  const toM = (lng: number, lat: number): [number, number] => [
    (lng / 180) * Math.PI * EARTH_RADIUS,
    Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360)) * EARTH_RADIUS,
  ];
  const m = pts.map((p) => toM(p[0]!, p[1]!));
  const [cx, cy] = toM(vp.longitude, vp.latitude);
  const maxR = (vp.width / S / vp.scale) * 4;
  const xs = m.map((p) => Math.max(cx - maxR, Math.min(cx + maxR, p[0])));
  const ys = m.map((p) => Math.max(cy - maxR, Math.min(cy + maxR, p[1])));
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
