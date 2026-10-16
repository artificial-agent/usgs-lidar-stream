import { describe, expect, it } from 'vitest';
import { buildViridisLut, colorByElevation } from '../../src/color/colormap';

const lut = buildViridisLut();
const entry = (i: number): number[] => Array.from(lut.subarray(i * 3, i * 3 + 3));

describe('viridis LUT', () => {
  it('matches reference viridis colours', () => {
    // Reference values from matplotlib _viridis_data at 0, 0.5 and 1.
    const refs: [number, number[]][] = [
      [0, [68, 1, 84]],
      [128, [33, 145, 140]],
      [255, [253, 231, 37]],
    ];
    for (const [i, rgb] of refs) {
      expect(entry(i)).toEqual(rgb);
    }
  });
  it('has monotonic increasing luminance', () => {
    let prev = -1;
    for (let i = 0; i < 256; i += 15) {
      const [r, g, b] = entry(i) as [number, number, number];
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      expect(y).toBeGreaterThan(prev);
      prev = y;
    }
  });
});

describe('colorByElevation', () => {
  const pos = new Float32Array([0, 0, -5, 0, 0, 0, 0, 0, 50, 0, 0, 100, 0, 0, 500]);
  it('maps the range ends to the LUT ends and clamps outliers', () => {
    const c = colorByElevation(pos, 0, 100, lut);
    expect(c.length).toBe(15);
    expect(Array.from(c.subarray(0, 3))).toEqual(entry(0));
    expect(Array.from(c.subarray(3, 6))).toEqual(entry(0));
    expect(Array.from(c.subarray(6, 9))).toEqual(entry(128));
    expect(Array.from(c.subarray(9, 12))).toEqual(entry(255));
    expect(Array.from(c.subarray(12, 15))).toEqual(entry(255));
  });
  it('handles a flat range', () => {
    expect(Array.from(colorByElevation(pos, 7, 7, lut).subarray(0, 3))).toEqual(entry(0));
  });
  it('does not change its input', () => {
    const copy = pos.slice();
    colorByElevation(pos, 0, 100, lut);
    expect(pos).toEqual(copy);
  });
});
