import type { Bbox } from '../geo/polygon';
import type { PointTransform } from '../las/points';
import { TransientError } from '../net/http';
import type { DecodeResult, WorkerRequest, WorkerResponse } from './protocol';

export interface DecodeJob {
  readonly promise: Promise<DecodeResult>;
  cancel(): void;
}

/** What the engine needs from a decoder. The pool implements it; tests use a fake. */
export interface Decoder {
  decode(url: string, transform: PointTransform, grid: { bbox: Bbox; res: number }): DecodeJob;
}

export class AbortedError extends Error {
  constructor() {
    super('aborted');
    this.name = 'AbortedError';
  }
}

/** A decode that failed and must not be retried (bad data, HTTP 404). */
export class PermanentDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentDecodeError';
  }
}

/** The part of the Worker API that the pool uses. */
export interface WorkerLike {
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((ev: ErrorEvent) => void) | null;
  postMessage(msg: WorkerRequest): void;
  terminate(): void;
}

export interface PoolOptions {
  /**
   * A job without an answer or a progress message for this time fails as transient, and the pool
   * checks its worker. Progress messages restart the time, so a slow download that still receives
   * data does not time out; a stalled download or a hung decode does.
   */
  readonly jobTimeoutMs: number;
  /** A worker that does not answer a ping in this time is replaced. */
  readonly pingTimeoutMs: number;
  /** After this many replacements in a row without a result, jobs fail as permanent. */
  readonly maxRespawns: number;
}

export const DEFAULT_POOL_OPTIONS: PoolOptions = { jobTimeoutMs: 30_000, pingTimeoutMs: 5000, maxRespawns: 5 };

interface Pending {
  readonly worker: number;
  timer: ReturnType<typeof setTimeout>;
  resolve(r: DecodeResult): void;
  reject(e: Error): void;
}

interface Slot {
  worker: WorkerLike;
  load: number;
  /** Pending ping id and its timer, while a liveness check runs. */
  ping: { id: number; timer: ReturnType<typeof setTimeout> } | null;
}

/**
 * Fixed-size pool of decode workers. Each job goes to the worker with the
 * fewest open jobs. A worker that fails or stops to answer is replaced, and
 * its open jobs fail as transient, so the engine retries them.
 */
export class DecodePool implements Decoder {
  private readonly slots: Slot[];
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private respawnsInRow = 0;

  constructor(
    size: number,
    private readonly factory: () => WorkerLike,
    private readonly opts: PoolOptions = DEFAULT_POOL_OPTIONS,
  ) {
    this.slots = Array.from({ length: size }, (_, i) => ({ worker: this.spawn(i), load: 0, ping: null }));
  }

  decode(url: string, transform: PointTransform, grid: { bbox: Bbox; res: number }): DecodeJob {
    const id = this.nextId++;
    if (this.respawnsInRow > this.opts.maxRespawns) {
      return { promise: Promise.reject(new PermanentDecodeError('decode workers fail to start')), cancel: () => {} };
    }
    let w = 0;
    for (let i = 1; i < this.slots.length; i++) if (this.slots[i]!.load < this.slots[w]!.load) w = i;
    const promise = new Promise<DecodeResult>((resolve, reject) => {
      const timer = setTimeout(() => this.onTimeout(id), this.opts.jobTimeoutMs);
      this.pending.set(id, { worker: w, timer, resolve, reject });
    });
    this.slots[w]!.load++;
    this.slots[w]!.worker.postMessage({ type: 'decode', id, url, transform, grid });
    return {
      promise,
      cancel: () => {
        const p = this.pending.get(id);
        if (p) this.slots[p.worker]!.worker.postMessage({ type: 'cancel', id });
      },
    };
  }

  private spawn(i: number): WorkerLike {
    const w = this.factory();
    w.onmessage = (ev) => this.onMessage(i, ev.data);
    w.onerror = (ev) => {
      ev.preventDefault();
      this.respawn(i, `decode worker ${i} failed: ${ev.message}`);
    };
    return w;
  }

  /** Replaces worker `i`; its open jobs fail as transient. */
  private respawn(i: number, reason: string): void {
    const slot = this.slots[i]!;
    slot.worker.terminate();
    if (slot.ping) clearTimeout(slot.ping.timer);
    slot.ping = null;
    this.respawnsInRow++;
    for (const [id, p] of this.pending) if (p.worker === i) this.settle(id, p, () => p.reject(new TransientError(reason)));
    slot.load = 0;
    // A worker that fails at start (for example a blocked script) would fail again: stop after the limit.
    if (this.respawnsInRow <= this.opts.maxRespawns) slot.worker = this.spawn(i);
  }

  private settle(id: number, p: Pending, done: () => void): void {
    clearTimeout(p.timer);
    this.pending.delete(id);
    this.slots[p.worker]!.load--;
    done();
  }

  private onTimeout(id: number): void {
    const p = this.pending.get(id);
    if (!p) return;
    const slot = this.slots[p.worker]!;
    // Abort the request; a late answer for this id is ignored.
    slot.worker.postMessage({ type: 'cancel', id });
    this.settle(id, p, () => p.reject(new TransientError(`decode job made no progress for ${this.opts.jobTimeoutMs / 1000} s`)));
    // A worker with a blocked event loop (a hung decode) cannot answer: check it.
    if (slot.ping) return;
    const pingId = this.nextId++;
    const worker = p.worker;
    slot.ping = {
      id: pingId,
      timer: setTimeout(() => this.respawn(worker, `decode worker ${worker} does not answer`), this.opts.pingTimeoutMs),
    };
    slot.worker.postMessage({ type: 'ping', id: pingId });
  }

  private onMessage(worker: number, msg: WorkerResponse): void {
    if (msg.type === 'pong') {
      const slot = this.slots[worker]!;
      if (slot.ping?.id === msg.id) {
        clearTimeout(slot.ping.timer);
        slot.ping = null;
      }
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    if (msg.type === 'progress') {
      clearTimeout(p.timer);
      p.timer = setTimeout(() => this.onTimeout(msg.id), this.opts.jobTimeoutMs);
      return;
    }
    if (msg.type === 'result') {
      this.respawnsInRow = 0;
      this.settle(msg.id, p, () => p.resolve(msg));
      return;
    }
    const err = msg.aborted ? new AbortedError() : msg.transient ? new TransientError(msg.message) : new PermanentDecodeError(msg.message);
    // An HTTP answer shows the worker runs.
    this.respawnsInRow = 0;
    this.settle(msg.id, p, () => p.reject(err));
  }
}
