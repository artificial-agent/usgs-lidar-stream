import { describe, expect, it } from 'vitest';
import { applyShade, shadePoints } from '../../src/color/shade';

/** Points on a 16 x 16 grid (1 m apart) with z from a function. */
function surface(z: (x: number, y: number) => number): Float32Array {
  const p = new Float32Array(16 * 16 * 3);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) p.set([x, y, z(x, y)], (y * 16 + x) * 3);
  return p;
}

describe('shadePoints', () => {
  it('keeps a flat surface at full brightness', () => {
    expect(
      new Set(
        shadePoints(
          surface(() => 5),
          16,
        ),
      ),
    ).toEqual(new Set([255]));
  });
  it('lights a slope that faces north-west and darkens one that faces south-east', () => {
    // z falls towards the north-west: the slope faces the light.
    const towardsLight = shadePoints(
      surface((x, y) => x - y),
      16,
    );
    const awayFromLight = shadePoints(
      surface((x, y) => y - x),
      16,
    );
    const mid = 8 * 16 + 8;
    expect(towardsLight[mid]).toBe(255);
    expect(awayFromLight[mid]).toBeLessThan(160);
  });
  it('returns full brightness for no points or one point', () => {
    expect(shadePoints(new Float32Array(0), 8)).toHaveLength(0);
    expect(Array.from(shadePoints(new Float32Array([1, 2, 3]), 8))).toEqual([255]);
  });
});

describe('applyShade', () => {
  it('multiplies each colour channel by the shade factor', () => {
    expect(Array.from(applyShade(new Uint8Array([200, 100, 0, 255, 255, 255]), new Uint8Array([255, 128]), 3))).toEqual([
      200, 100, 0, 128, 128, 128,
    ]);
  });
});
