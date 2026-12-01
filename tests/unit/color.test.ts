import { describe, expect, it } from 'vitest';
import { buildElevationLut, buildViridisLut, buildYearLut, colorByElevation, ELEVATION_RAMP_START } from '../../src/color/colormap';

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

/** WCAG contrast ratio of two sRGB colours. */
function contrast(a: readonly number[], b: readonly number[]): number {
  const lum = (c: readonly number[]): number => {
    const l = c.map((v) => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('height ramp', () => {
  const height = buildElevationLut();
  it('starts on viridis past its darkest purple and ends on its yellow', () => {
    expect(ELEVATION_RAMP_START).toBeGreaterThan(0.1);
    expect(Array.from(height.subarray(765, 768))).toEqual(entry(255));
    // The basemap background is about #0e0e0e: the lowest height stays visible on it.
    expect(contrast(entry(0), [14, 14, 14])).toBeLessThan(1.5);
    expect(contrast(Array.from(height.subarray(0, 3)), [14, 14, 14])).toBeGreaterThan(2);
  });
});

describe('survey year colours', () => {
  it('share no colour with the height ramp', () => {
    const years = buildYearLut();
    const height = buildElevationLut();
    for (let k = 0; k < 256; k += 5) {
      const y = years.subarray(k * 3, k * 3 + 3);
      let nearest = Infinity;
      for (let j = 0; j < 256; j++)
        nearest = Math.min(nearest, Math.hypot(y[0]! - height[j * 3]!, y[1]! - height[j * 3 + 1]!, y[2]! - height[j * 3 + 2]!));
      expect(nearest).toBeGreaterThan(60);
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
