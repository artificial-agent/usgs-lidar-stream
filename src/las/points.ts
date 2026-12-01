/**
 * Conversion of raw LAS point records to render-ready typed arrays.
 * All functions are pure; per-point work runs in flat loops over typed arrays.
 */

export interface LasHeader {
  readonly versionMajor: number;
  readonly versionMinor: number;
  readonly pointFormat: number;
  readonly recordLength: number;
  readonly pointCount: number;
  readonly scale: readonly [number, number, number];
  readonly offset: readonly [number, number, number];
}

/** Placement of decoded points in render space. */
export interface PointTransform {
  /** EPSG:3857 x/y of the node origin; positions are offsets from it. */
  readonly originX: number;
  readonly originY: number;
  /** Ground metres per EPSG:3857 metre at the origin latitude. */
  readonly groundScale: number;
}

export interface PointArrays {
  readonly count: number;
  /** x, y, z in metres east, north, up from the origin. */
  readonly positions: Float32Array;
  readonly intensity: Uint16Array;
  readonly classification: Uint8Array;
  /** r, g, b in 0..255, or null when the point format has no colour. */
  readonly rgb: Uint8Array | null;
  /** 1 for a point with the LAS "withheld" flag (not a valid surface return), or null when no point has it. */
  readonly withheld: Uint8Array | null;
  /**
   * True for LAS 1.0-1.3 point formats (0-5). Such 3DEP projects follow the
   * USGS Lidar Base Specification v1.0, where class 11 means "withheld"
   * (not "road surface" as in LAS 1.4).
   */
  readonly legacyClasses: boolean;
  readonly zMin: number;
  readonly zMax: number;
}

/** Decoded points with a per-point hillshade factor (0..255, 255 = fully lit). */
export interface ShadedPoints extends PointArrays {
  readonly shade: Uint8Array;
}

/** Parses the fields of a LAS 1.0-1.4 public header block that the decoder needs. */
export function parseLasHeader(bytes: Uint8Array): LasHeader {
  if (bytes.byteLength < 227) throw new Error('LAS header: buffer too short');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sig = String.fromCharCode(bytes[0]!, bytes[1]!, bytes[2]!, bytes[3]!);
  if (sig !== 'LASF') throw new Error('LAS header: missing LASF signature');
  const versionMajor = v.getUint8(24);
  const versionMinor = v.getUint8(25);
  const legacyCount = v.getUint32(107, true);
  const pointCount = versionMinor >= 4 && legacyCount === 0 && bytes.byteLength >= 255 ? Number(v.getBigUint64(247, true)) : legacyCount;
  return {
    versionMajor,
    versionMinor,
    // Bits 6 and 7 flag compression; the format id is in the low 6 bits.
    pointFormat: v.getUint8(104) & 0x3f,
    recordLength: v.getUint16(105, true),
    pointCount,
    scale: [v.getFloat64(131, true), v.getFloat64(139, true), v.getFloat64(147, true)],
    offset: [v.getFloat64(155, true), v.getFloat64(163, true), v.getFloat64(171, true)],
  };
}

interface FormatLayout {
  readonly classOffset: number;
  readonly classMask: number;
  /** Byte and bit of the "withheld" flag. */
  readonly withheldOffset: number;
  readonly withheldMask: number;
  readonly rgbOffset: number | null;
  readonly minLength: number;
}

/** Byte layout of the fields this viewer reads, per LAS point data record format. */
export function formatLayout(format: number): FormatLayout {
  switch (format) {
    case 0:
      return { classOffset: 15, classMask: 0x1f, withheldOffset: 15, withheldMask: 0x80, rgbOffset: null, minLength: 20 };
    case 1:
      return { classOffset: 15, classMask: 0x1f, withheldOffset: 15, withheldMask: 0x80, rgbOffset: null, minLength: 28 };
    case 2:
      return { classOffset: 15, classMask: 0x1f, withheldOffset: 15, withheldMask: 0x80, rgbOffset: 20, minLength: 26 };
    case 3:
      return { classOffset: 15, classMask: 0x1f, withheldOffset: 15, withheldMask: 0x80, rgbOffset: 28, minLength: 34 };
    case 4:
      return { classOffset: 15, classMask: 0x1f, withheldOffset: 15, withheldMask: 0x80, rgbOffset: null, minLength: 57 };
    case 5:
      return { classOffset: 15, classMask: 0x1f, withheldOffset: 15, withheldMask: 0x80, rgbOffset: 28, minLength: 63 };
    case 6:
      return { classOffset: 16, classMask: 0xff, withheldOffset: 15, withheldMask: 0x04, rgbOffset: null, minLength: 30 };
    case 7:
      return { classOffset: 16, classMask: 0xff, withheldOffset: 15, withheldMask: 0x04, rgbOffset: 30, minLength: 36 };
    case 8:
      return { classOffset: 16, classMask: 0xff, withheldOffset: 15, withheldMask: 0x04, rgbOffset: 30, minLength: 38 };
    case 9:
      return { classOffset: 16, classMask: 0xff, withheldOffset: 15, withheldMask: 0x04, rgbOffset: null, minLength: 59 };
    case 10:
      return { classOffset: 16, classMask: 0xff, withheldOffset: 15, withheldMask: 0x04, rgbOffset: 30, minLength: 67 };
    default:
      throw new Error(`LAS point format ${format} is not supported`);
  }
}

/**
 * Converts `count` packed point records into typed arrays.
 * `records` holds the records back to back, each `header.recordLength` bytes long.
 */
export function extractPoints(records: Uint8Array, header: LasHeader, count: number, t: PointTransform): PointArrays {
  const len = header.recordLength;
  const layout = formatLayout(header.pointFormat);
  if (len < layout.minLength) {
    throw new Error(`LAS record length ${len} is too short for format ${header.pointFormat}`);
  }
  if (records.byteLength < count * len) throw new Error('LAS records: buffer too short');

  const v = new DataView(records.buffer, records.byteOffset, records.byteLength);
  const positions = new Float32Array(count * 3);
  const intensity = new Uint16Array(count);
  const classification = new Uint8Array(count);

  // Fold scale, offset, origin and ground scale into one multiply-add per axis.
  const ax = header.scale[0] * t.groundScale;
  const bx = (header.offset[0] - t.originX) * t.groundScale;
  const ay = header.scale[1] * t.groundScale;
  const by = (header.offset[1] - t.originY) * t.groundScale;
  const az = header.scale[2];
  const bz = header.offset[2];
  const { classOffset, classMask, withheldOffset, withheldMask } = layout;
  let withheld: Uint8Array | null = null;

  let zMin = Infinity;
  let zMax = -Infinity;
  for (let i = 0, p = 0; i < count; i++, p += len) {
    const z = v.getInt32(p + 8, true) * az + bz;
    positions[i * 3] = v.getInt32(p, true) * ax + bx;
    positions[i * 3 + 1] = v.getInt32(p + 4, true) * ay + by;
    positions[i * 3 + 2] = z;
    if (z < zMin) zMin = z;
    if (z > zMax) zMax = z;
    intensity[i] = v.getUint16(p + 12, true);
    classification[i] = records[p + classOffset]! & classMask;
    if (records[p + withheldOffset]! & withheldMask) {
      withheld ??= new Uint8Array(count);
      withheld[i] = 1;
    }
  }

  let rgb: Uint8Array | null = null;
  if (layout.rgbOffset !== null) {
    const o = layout.rgbOffset;
    // LAS stores 16-bit colour, but many writers store 8-bit values unscaled.
    let maxC = 0;
    for (let i = 0, p = o; i < count; i++, p += len) {
      const m = Math.max(v.getUint16(p, true), v.getUint16(p + 2, true), v.getUint16(p + 4, true));
      if (m > maxC) maxC = m;
    }
    const shift = maxC > 255 ? 8 : 0;
    rgb = new Uint8Array(count * 3);
    for (let i = 0, p = o; i < count; i++, p += len) {
      rgb[i * 3] = v.getUint16(p, true) >> shift;
      rgb[i * 3 + 1] = v.getUint16(p + 2, true) >> shift;
      rgb[i * 3 + 2] = v.getUint16(p + 4, true) >> shift;
    }
  }

  return {
    count,
    positions,
    intensity,
    classification,
    rgb,
    withheld,
    legacyClasses: header.pointFormat <= 5,
    zMin: count ? zMin : 0,
    zMax: count ? zMax : 0,
  };
}
