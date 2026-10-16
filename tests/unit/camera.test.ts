import { WebMercatorViewport } from '@deck.gl/core';
import { describe, expect, it } from 'vitest';
import { lngLatToMercator } from '../../src/geo/mercator';
import { cameraFromViewport, viewBboxMercator } from '../../src/render/camera';

describe('cameraFromViewport', () => {
  const vp = new WebMercatorViewport({ longitude: -105.2, latitude: 39.4, zoom: 14, pitch: 55, bearing: 30, width: 1200, height: 800 });
  const zShift = -2000;
  const cam = cameraFromViewport(vp, zShift);

  /** Screen pixel of a scene point through the camera matrix. */
  function toScreen(x: number, y: number, zScene: number): [number, number] {
    const m = cam.viewProj;
    const cx = m[0]! * x + m[4]! * y + m[8]! * zScene + m[12]!;
    const cy = m[1]! * x + m[5]! * y + m[9]! * zScene + m[13]!;
    const cw = m[3]! * x + m[7]! * y + m[11]! * zScene + m[15]!;
    return [((cx / cw + 1) / 2) * vp.width, ((1 - cy / cw) / 2) * vp.height];
  }

  it.each([
    [-105.2, 39.4, 2000],
    [-105.19, 39.405, 2100],
    [-105.21, 39.395, 1950],
  ])('matches deck.gl projection at %f, %f, %f m', (lng, lat, z) => {
    const [x, y] = lngLatToMercator(lng, lat);
    const expected = vp.project([lng, lat, z + zShift]);
    const got = toScreen(x, y, (z + zShift) * cam.zScale);
    expect(got[0]).toBeCloseTo(expected[0]!, 0);
    expect(got[1]).toBeCloseTo(expected[1]!, 0);
  });

  it('puts the camera above the ground', () => {
    expect(cam.position[2]).toBeGreaterThan(0);
  });

  it('gives a view box around the centre', () => {
    const b = viewBboxMercator(vp);
    const [cx, cy] = lngLatToMercator(-105.2, 39.4);
    expect(b[0]).toBeLessThan(cx);
    expect(b[2]).toBeGreaterThan(cx);
    expect(b[1]).toBeLessThan(cy);
    expect(b[3]).toBeGreaterThan(cy);
  });
});
