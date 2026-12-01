import { describe, expect, it } from 'vitest';
import { buildViridisLut } from '../../src/color/colormap';
import {
  buildClassificationLut,
  classesPresent,
  classFilterIndices,
  classInfo,
  classKeepLut,
  colorByClassification,
  colorByIntensity,
  colorize,
  gather,
  classSchemeOf,
  INTENSITY_FLOOR,
  intensityRange,
  intensityStretch,
  isLegacyScheme,
} from '../../src/color/modes';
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

describe('class names', () => {
  it('follows the class scheme of the USGS specification of the survey year', () => {
    // Lidar Base Specification v1.0 (2012-2014), v1.1-v1.2 (2014-2018), v1.3 and later (2018-).
    expect(classSchemeOf(2013)).toBe('usgs-2012');
    expect(classSchemeOf(null)).toBe('usgs-2012');
    expect(classSchemeOf(2016)).toBe('usgs-2014');
    expect(classSchemeOf(2018)).toBe('asprs');
    expect(isLegacyScheme('usgs-2012')).toBe(true);
    expect(isLegacyScheme('usgs-2014')).toBe(true);
    expect(isLegacyScheme('asprs')).toBe(false);
  });
  it('names classes 10, 11 and 17 by scheme', () => {
    // v1.0-v1.2: class 10 is ignored ground; v1.3 moved it to class 20 because of the ASPRS "rail" code.
    expect(classInfo(10, 'usgs-2012').name).toBe('Ground near water edges');
    expect(classInfo(10, 'usgs-2014').name).toBe('Ground near water edges');
    expect(classInfo(10, 'asprs').name).toBe('Rail');
    expect(classInfo(11, 'usgs-2012').name).toBe('Left out (withheld)');
    // v1.1 added class 17 for bridge decks; v1.0 has no class 17.
    expect(classInfo(17, 'usgs-2014').name).toBe('Bridge deck');
    expect(classInfo(17, 'asprs').name).toBe('Bridge deck');
    expect(classInfo(17, 'usgs-2012').name).toBe('Other (set by the survey)');
    expect(classInfo(99, 'asprs')).toEqual({ code: 99, name: 'Other', rgb: [170, 170, 170] });
  });
  it('colours older class 10 like ground', () => {
    const older = buildClassificationLut('usgs-2014');
    expect(Array.from(older.subarray(30, 33))).toEqual([120, 90, 60]);
    expect(Array.from(classLut.subarray(30, 33))).toEqual([120, 80, 50]);
  });
});

describe('intensity colours', () => {
  it('maps the range to a grey ramp from the floor to white and clamps', () => {
    const c = colorByIntensity(p.intensity, 0, 1000);
    expect([c[0], c[3], c[6]]).toEqual([INTENSITY_FLOOR, Math.round(INTENSITY_FLOOR + (255 - INTENSITY_FLOOR) / 2), 255]);
    expect(Array.from(colorByIntensity(Uint16Array.from([2000]), 0, 1000))).toEqual([255, 255, 255]);
  });
  it('brightens dark values with a gamma below 1', () => {
    const mid = (g: number): number => colorByIntensity(Uint16Array.from([250]), 0, 1000, g)[0]!;
    expect(mid(0.5)).toBeGreaterThan(mid(1));
  });
  it('finds quantiles with a histogram', () => {
    const v = Uint16Array.from({ length: 1001 }, (_, i) => i);
    expect(intensityRange(v, 0.1, 0.9)).toEqual([100, 900]);
    expect(intensityRange(new Uint16Array(0), 0, 1)).toEqual([0, 0]);
  });
  it('chooses a gamma that puts the median at a light middle grey', () => {
    // Most values dark: the median is at about 1/7.5 of the range, so gamma = log(0.6) / log(0.133) = 0.25.
    const dark = Uint16Array.from({ length: 1001 }, (_, i) => Math.round((i / 1000) ** 3 * 1000));
    expect(intensityStretch(dark).gamma).toBeCloseTo(0.254, 2);
    // Evenly spread values: the median is in the middle, so a mild gamma.
    expect(intensityStretch(Uint16Array.from({ length: 1001 }, (_, i) => i)).gamma).toBeCloseTo(Math.log(0.6) / Math.log(0.5), 2);
    expect(intensityStretch(new Uint16Array(0))).toEqual({ lo: 0, hi: 0, gamma: 1 });
  });
  it('leaves the noise classes out of the contrast', () => {
    // Noise points (class 7) with intensity 0 would pull the low end down.
    const v = Uint16Array.from({ length: 200 }, (_, i) => (i < 100 ? 0 : 100 + i));
    const c = Uint8Array.from({ length: 200 }, (_, i) => (i < 100 ? 7 : 2));
    expect(intensityStretch(v).lo).toBe(0);
    expect(intensityStretch(v, c).lo).toBeGreaterThanOrEqual(200);
  });
});

describe('colorize', () => {
  const params = {
    zRange: [0, 100] as const,
    intensity: { lo: 0, hi: 1000, gamma: 1 },
    elevationLut,
    classLut,
    projectColor: [9, 8, 7] as const,
  };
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
  it('hides class 11 as withheld only in older USGS surveys', () => {
    const c = Uint8Array.from([11, 2]);
    expect(Array.from(classFilterIndices(c, classKeepLut(false, true, true))!)).toEqual([1]);
    expect(classFilterIndices(c, classKeepLut(false, true, false))).toBeNull();
    expect(classFilterIndices(c, classKeepLut(false, false, true))).toBeNull();
  });
  it('keeps ground near water edges as bare ground (class 20, or 10 in older surveys)', () => {
    const c = Uint8Array.from([2, 10, 20, 6]);
    expect(Array.from(classFilterIndices(c, classKeepLut(true, true, false))!)).toEqual([0, 2]);
    expect(Array.from(classFilterIndices(c, classKeepLut(true, true, true))!)).toEqual([0, 1]);
  });
  it('drops points marked withheld', () => {
    expect(Array.from(classFilterIndices(Uint8Array.from([2, 2, 2]), classKeepLut(false, true), Uint8Array.from([0, 1, 0]))!)).toEqual([
      0, 2,
    ]);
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
    const many = {
      ...node,
      positions: new Float32Array(30 * 3).map((_, i) => (i % 3 === 2 ? 1500 + Math.floor(i / 3) : 0)),
      classification: new Uint8Array(30).fill(2),
    };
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
  it('takes the low end from the ground and lets a few towers saturate', () => {
    // A city block: 400 ground points at 1600-1603 m, 500 roofs at 1620 m, 100 tower points at 1700-1800 m, 20 pit points at 1500 m.
    const z: number[] = [];
    const cls: number[] = [];
    const add = (n: number, f: (i: number) => number, c: number): void => {
      for (let i = 0; i < n; i++) {
        z.push(f(i));
        cls.push(c);
      }
    };
    add(400, (i) => 1600 + (i % 4), 2);
    add(500, () => 1620, 6);
    add(100, (i) => 1700 + i, 6);
    add(20, () => 1500, 1);
    const city = {
      positions: Float32Array.from(z.flatMap((v) => [0, 0, v])),
      classification: Uint8Array.from(cls),
      originX: 0,
      originY: 0,
      groundScale: 1,
    };
    const [lo, hi] = zRangeNear([city], 0, 0, 10, 0.02, 0.98)!;
    // The pits sit below the ground: the ground sets the low end.
    expect(lo).toBe(1600);
    // The 98 % quantile is a tower point at 1779 m; the typical top (90 %) is 1620 m: the range ends at 1600 + 1.5 * 20 m.
    expect(hi).toBe(1630);
  });
  it('widens a flat range to one metre', () => {
    expect(zRangeNear([{ ...node, positions: Float32Array.from([0, 0, 7, 1, 1, 7]) }], 1000, 2000, 50, 0, 1)).toEqual([6.5, 7.5]);
  });
  it('reads a bounded sample of a large node', () => {
    const big = { ...node, positions: new Float32Array(300_000 * 3), classification: new Uint8Array(300_000) };
    expect(zRangeNear([big], 1000, 2000, 50, 0, 1, 1000)).toEqual([-0.5, 0.5]);
  });
});
