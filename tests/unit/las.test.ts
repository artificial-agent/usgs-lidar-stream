import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createLazPerf } from 'laz-perf';
import { extractPoints, formatLayout, parseLasHeader, type LasHeader } from '../../src/las/points';
import { decodeLaz } from '../../src/worker/lazDecode';

const identity = { originX: 0, originY: 0, groundScale: 1 };

function header(format: number, recordLength: number): LasHeader {
  return {
    versionMajor: 1,
    versionMinor: 4,
    pointFormat: format,
    recordLength,
    pointCount: 2,
    scale: [0.01, 0.01, 0.01],
    offset: [100, 200, 10],
  };
}

/** Two packed records with known values. */
function records(format: number, len: number): Uint8Array {
  const buf = new Uint8Array(len * 2);
  const v = new DataView(buf.buffer);
  const L = formatLayout(format);
  for (let i = 0; i < 2; i++) {
    const p = i * len;
    v.setInt32(p, 100 * (i + 1), true); // x = 100 + 1.00*(i+1)
    v.setInt32(p + 4, -50, true);
    v.setInt32(p + 8, 1000 * i, true);
    v.setUint16(p + 12, 300 + i, true);
    buf[p + L.classOffset] = format < 6 ? 0xe0 | (2 + i) : 2 + i; // flag bits above class in legacy formats
    if (L.rgbOffset !== null) {
      v.setUint16(p + L.rgbOffset, 0xff00, true);
      v.setUint16(p + L.rgbOffset + 2, 0x8000, true);
      v.setUint16(p + L.rgbOffset + 4, 0x0100, true);
    }
  }
  return buf;
}

describe('extractPoints', () => {
  for (const [format, len] of [
    [1, 28],
    [3, 34],
    [6, 30],
    [7, 36],
  ] as const) {
    it(`reads format ${format}`, () => {
      const p = extractPoints(records(format, len), header(format, len), 2, identity);
      expect(Array.from(p.positions)).toEqual([101, 199.5, 10, 102, 199.5, 20]);
      expect(Array.from(p.intensity)).toEqual([300, 301]);
      expect(Array.from(p.classification)).toEqual([2, 3]);
      expect([p.zMin, p.zMax]).toEqual([10, 20]);
      // The legacy records carry flag bits 5-7, so the withheld bit (7) is set.
      expect(p.withheld === null ? null : Array.from(p.withheld)).toEqual(format < 6 ? [1, 1] : null);
      expect(p.legacyClasses).toBe(format < 6);
      if (formatLayout(format).rgbOffset === null) expect(p.rgb).toBeNull();
      else expect(Array.from(p.rgb!.subarray(0, 3))).toEqual([255, 128, 1]);
    });
  }

  it('reads the withheld flag of LAS 1.4 formats', () => {
    const buf = records(6, 30);
    buf[30 + 15] = 0x04;
    expect(Array.from(extractPoints(buf, header(6, 30), 2, identity).withheld!)).toEqual([0, 1]);
  });

  it('keeps 8-bit colour values unscaled', () => {
    const buf = records(2, 26);
    const v = new DataView(buf.buffer);
    for (let i = 0; i < 2; i++) for (let c = 0; c < 3; c++) v.setUint16(i * 26 + 20 + c * 2, 200, true);
    const p = extractPoints(buf, header(2, 26), 2, identity);
    expect(Array.from(p.rgb!)).toEqual([200, 200, 200, 200, 200, 200]);
  });

  it('applies origin and ground scale', () => {
    const p = extractPoints(records(1, 28), header(1, 28), 2, { originX: 101, originY: 199.5, groundScale: 0.5 });
    expect(Array.from(p.positions)).toEqual([0, 0, 10, 0.5, 0, 20]);
  });

  it('rejects short records and unknown formats', () => {
    expect(() => extractPoints(records(1, 28), header(1, 20), 2, identity)).toThrow();
    expect(() => formatLayout(11)).toThrow();
  });
});

describe('decodeLaz on a real 3DEP node', () => {
  const file = fileURLToPath(new URL('../fixtures/CO_Denver_2008-0-0-0-0.laz', import.meta.url));
  const bytes = new Uint8Array(readFileSync(file));

  it('parses the header', () => {
    const h = parseLasHeader(bytes);
    expect(h).toMatchObject({ versionMajor: 1, versionMinor: 2, pointFormat: 1, recordLength: 32, pointCount: 27926 });
  });

  it('decodes every point inside the node bounds', async () => {
    const lp = await createLazPerf();
    const p = decodeLaz(lp, bytes, identity);
    expect(p.count).toBe(27926);
    // ept.json bounds of CO_Denver_2008 (EPSG:3857).
    const [minX, minY, , maxX, maxY] = [-11724341, 4783807, -44438, -11630695, 4877453, 49208];
    let inside = 0;
    for (let i = 0; i < p.count; i++) {
      const x = p.positions[i * 3]!;
      const y = p.positions[i * 3 + 1]!;
      if (x >= minX && x <= maxX && y >= minY && y <= maxY) inside++;
    }
    expect(inside).toBe(p.count);
    expect(p.zMin).toBeGreaterThan(1000); // Denver is about 1600 m above sea level.
    expect(p.zMax).toBeLessThan(5000);
  });
});
