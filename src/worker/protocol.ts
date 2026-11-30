import type { Bbox } from '../geo/polygon';
import type { PointTransform, ShadedPoints } from '../las/points';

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

/** Liveness check: a worker that runs its event loop answers with a pong. */
export interface PingRequest {
  readonly type: 'ping';
  readonly id: number;
}

export type WorkerRequest = DecodeRequest | CancelRequest | PingRequest;

export interface DecodeResult {
  readonly type: 'result';
  readonly id: number;
  readonly points: ShadedPoints;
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
  /** True when a later attempt can succeed (network error, HTTP 5xx, 408, 429). */
  readonly transient: boolean;
}

export interface Pong {
  readonly type: 'pong';
  readonly id: number;
}

/** Sign of life for an open job: download bytes arrived, or the decode starts. The pool restarts the job timeout. */
export interface Progress {
  readonly type: 'progress';
  readonly id: number;
}

export type WorkerResponse = DecodeResult | DecodeError | Pong | Progress;

/** The buffers of a result, so postMessage moves them instead of copying. */
export function transferList(p: ShadedPoints, occupancy: Uint8Array): ArrayBuffer[] {
  const list = [p.positions.buffer, p.intensity.buffer, p.classification.buffer, p.shade.buffer, occupancy.buffer];
  if (p.rgb) list.push(p.rgb.buffer);
  if (p.withheld) list.push(p.withheld.buffer);
  return list as ArrayBuffer[];
}
