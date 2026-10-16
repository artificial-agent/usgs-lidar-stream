import type { LazPerf } from 'laz-perf/lib/worker/laz-perf.js';
import { extractPoints, parseLasHeader, type PointArrays, type PointTransform } from '../las/points';

/**
 * Decompresses one LAZ file with laz-perf and converts it to typed arrays.
 * All records go into one WASM heap block, which is copied out once,
 * so there is no allocation per point.
 */
export function decodeLaz(lp: LazPerf, bytes: Uint8Array, t: PointTransform): PointArrays {
  const header = parseLasHeader(bytes);
  const filePtr = lp._malloc(bytes.byteLength);
  let dataPtr = 0;
  const laszip = new lp.LASZip();
  try {
    lp.HEAPU8.set(bytes, filePtr);
    laszip.open(filePtr, bytes.byteLength);
    const count = laszip.getCount();
    const len = laszip.getPointLength();
    dataPtr = lp._malloc(Math.max(1, count * len));
    for (let i = 0; i < count; i++) laszip.getPoint(dataPtr + i * len);
    // Read HEAPU8 again: _malloc can grow memory and replace the view.
    const records = lp.HEAPU8.subarray(dataPtr, dataPtr + count * len);
    return extractPoints(records, { ...header, pointFormat: laszip.getPointFormat(), recordLength: len }, count, t);
  } finally {
    laszip.delete();
    if (dataPtr) lp._free(dataPtr);
    lp._free(filePtr);
  }
}
