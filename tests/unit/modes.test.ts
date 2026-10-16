import { describe, expect, it } from 'vitest';
import { buildViridisLut } from '../../src/color/colormap';
import { buildClassificationLut, classesPresent, classFilterIndices, classKeepLut, colorByClassification, colorByIntensity, colorize, gather, intensityRange } from '../../src/color/modes';
import { groundElevationNear, zRangeNear } from '../../src/color/range';
import type { PointArrays } from '../../src/las/points';

const classLut = buildClassificationLut();
const elevationLut = buildViridisLut();

const p: PointArrays = {
  count: 3,
  positions: Float32Array.from([0, 0, 0, 1, 0, 50, 2, 0, 100]),
  intensity: Uint16Array.from([0, 500, 1000]),
  classification: Uint8Array.from([2, 6, 99]),
  rgb: null,
  withheld: null,
  legacyClasses: false,
  zMin: 0,
  zMax: 100,
};

describe('classification colours', () => {
  it('uses the ASPRS table and grey for unknown codes', () => {
    const c = colorByClassification(p.classification, classLut);
    expect(Array.from(c.subarray(0, 3))).toEqual([166, 116, 62]);
    expect(Array.from(c.subarray(3, 6))).toEqual([230, 90, 60]);
    expect(Array.from(c.subarray(6, 9))).toEqual([170, 170, 170]);
  });
});

describe('intensity colours', () => {
  it('maps the range to a grey ramp and clamps', () => {
    const c = colorByIntensity(p.intensity, 0, 1000);
    expect([c[0], c[3], c[6]]).toEqual([0, 127, 255]);
    expect(Array.from(colorByIntensity(Uint16Array.from([2000]), 0, 1000))).toEqual([255, 255, 255]);
  });
  it('finds quantiles with a histogram', () => {
    const v = Uint16Array.from({ length: 1001 }, (_, i) => i);
    expect(intensityRange(v, 0.1, 0.9)).toEqual([100, 900]);
    expect(intensityRange(new Uint16Array(0), 0, 1)).toEqual([0, 0]);
  });
});

describe('colorize', () => {
  const params = { zRange: [0, 100] as const, intensityRange: [0, 1000] as const, elevationLut, classLut, projectColor: [9, 8, 7] as const };
  it('falls back to elevation in RGB mode when the node has no colour', () => {
    expect(colorize(p, { ...params, mode: 'rgb' })).toEqual(colorize(p, { ...params, mode: 'elevation' }));
  });
  it('paints one colour per project in project mode', () => {
    expect(Array.from(colorize(p, { ...params, mode: 'project' }))).toEqual([9, 8, 7, 9, 8, 7, 9, 8, 7]);
  });
  it('returns the node colour in RGB mode', () => {
    const rgb = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(colorize({ ...p, rgb }, { ...params, mode: 'rgb' })).toBe(rgb);
  });
});

describe('ground filter', () => {
  it('returns indices of the wanted classes, or null when all pass', () => {
    expect(Array.from(classFilterIndices(p.classification, classKeepLut(true, false))!)).toEqual([0]);
    expect(classFilterIndices(Uint8Array.from([2, 2]), classKeepLut(true, false))).toBeNull();
  });
  it('hides the noise classes 7 and 18 on request', () => {
    const c = Uint8Array.from([1, 7, 2, 18]);
    expect(Array.from(classFilterIndices(c, classKeepLut(false, true))!)).toEqual([0, 2]);
    expect(classFilterIndices(c, classKeepLut(false, false))).toBeNull();
  });
  it('hides class 11 as withheld only in LAS 1.0-1.3 data', () => {
    const c = Uint8Array.from([11, 2]);
    expect(Array.from(classFilterIndices(c, classKeepLut(false, true, true))!)).toEqual([1]);
    expect(classFilterIndices(c, classKeepLut(false, true, false))).toBeNull();
    expect(classFilterIndices(c, classKeepLut(false, false, true))).toBeNull();
  });
  it('drops points marked withheld', () => {
    expect(Array.from(classFilterIndices(Uint8Array.from([2, 2, 2]), classKeepLut(false, true), Uint8Array.from([0, 1, 0]))!)).toEqual([0, 2]);
  });
  it('lists the classes that occur', () => {
    const f = classesPresent(Uint8Array.from([2, 6, 6]));
    expect([f[2], f[6], f[5]]).toEqual([1, 1, 0]);
  });
  it('gathers records', () => {
    const idx = Uint32Array.from([2, 0]);
    expect(Array.from(gather(p.positions, 3, idx, (n) => new Float32Array(n)))).toEqual([2, 0, 100, 0, 0, 0]);
  });
});

describe('scene elevation helpers', () => {
  const node = {
    positions: Float32Array.from([0, 0, 1600, 1, 1, 1602, 2, 2, 1650, 500, 500, 9999]),
    classification: Uint8Array.from([2, 2, 5, 2]),
    originX: 1000,
    originY: 2000,
    groundScale: 0.5,
  };
  it('takes the median ground z near a point, ignoring far points', () => {
    // Too few ground points for the ground median: falls back to the 10 % quantile of all near points.
    expect(groundElevationNear([node], 1000, 2000, 20)).toBe(1600);
    const many = { ...node, positions: new Float32Array(30 * 3).map((_, i) => (i % 3 === 2 ? 1500 + Math.floor(i / 3) : 0)), classification: new Uint8Array(30).fill(2) };
    expect(groundElevationNear([many], 1000, 2000, 5)).toBe(1515);
    expect(groundElevationNear([node], 9e6, 9e6, 5)).toBeNull();
  });
  it('takes z quantiles near the view centre only', () => {
    // Node origin (1000, 2000), ground scale 0.5: the point at local (500, 500) is 1000 EPSG:3857 m away.
    expect(zRangeNear([node], 1000, 2000, 50, 0, 1)).toEqual([1600, 1650]);
    expect(zRangeNear([node], 1000, 2000, 5000, 0, 1)).toEqual([1600, 9999]);
    expect(zRangeNear([node], 9e6, 9e6, 5, 0, 1)).toBeNull();
    expect(zRangeNear([], 0, 0, 5, 0, 1)).toBeNull();
  });
  it('widens a flat range to one metre', () => {
    expect(zRangeNear([{ ...node, positions: Float32Array.from([0, 0, 7, 1, 1, 7]) }], 1000, 2000, 50, 0, 1)).toEqual([6.5, 7.5]);
  });
  it('reads a bounded sample of a large node', () => {
    const big = { ...node, positions: new Float32Array(300_000 * 3), classification: new Uint8Array(300_000) };
    expect(zRangeNear([big], 1000, 2000, 50, 0, 1, 1000)).toEqual([-0.5, 0.5]);
  });
});
