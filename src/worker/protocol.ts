import type { Bbox } from '../geo/polygon';
import type { PointArrays, PointTransform } from '../las/points';

export interface DecodeRequest {
  readonly type: 'decode';
  readonly id: number;
  readonly url: string;
  readonly transform: PointTransform;
  /** Grid for the node's own occupancy tile (EPSG:3857 footprint, cells per side). */
  readonly grid: { readonly bbox: Bbox; readonly res: number };
}

export interface CancelRequest {
  readonly type: 'cancel';
  readonly id: number;
}

export type WorkerRequest = DecodeRequest | CancelRequest;

export interface DecodeResult {
  readonly type: 'result';
  readonly id: number;
  readonly points: PointArrays;
  readonly bytes: number;
  readonly fetchMs: number;
  readonly decodeMs: number;
  /** Cells of `grid` that contain points. */
  readonly occupancy: Uint8Array;
}

export interface DecodeError {
  readonly type: 'error';
  readonly id: number;
  readonly message: string;
  readonly aborted: boolean;
}

export type WorkerResponse = DecodeResult | DecodeError;

/** The buffers of a result, so postMessage moves them instead of copying. */
export function transferList(p: PointArrays, occupancy: Uint8Array): ArrayBuffer[] {
  const list = [p.positions.buffer, p.intensity.buffer, p.classification.buffer, occupancy.buffer];
  if (p.rgb) list.push(p.rgb.buffer);
  return list as ArrayBuffer[];
}
