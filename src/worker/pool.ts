import type { Bbox } from '../geo/polygon';
import type { PointTransform } from '../las/points';
import type { DecodeResult, WorkerRequest, WorkerResponse } from './protocol';

export interface DecodeJob {
  readonly promise: Promise<DecodeResult>;
  cancel(): void;
}

export class AbortedError extends Error {
  constructor() {
    super('aborted');
    this.name = 'AbortedError';
  }
}

interface Pending {
  readonly worker: number;
  resolve(r: DecodeResult): void;
  reject(e: Error): void;
}

/** Fixed pool of decode workers. Each job goes to the worker with the fewest open jobs. */
export class DecodePool {
  private readonly workers: Worker[];
  private readonly load: number[];
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;

  constructor(size: number, factory: () => Worker) {
    this.workers = Array.from({ length: size }, factory);
    this.load = this.workers.map(() => 0);
    this.workers.forEach((w, i) => {
      w.onmessage = (ev: MessageEvent<WorkerResponse>) => this.onMessage(i, ev.data);
      w.onerror = (ev) => {
        ev.preventDefault();
        this.failWorker(i, new Error(`decode worker ${i} failed: ${ev.message}`));
      };
    });
  }

  get inFlight(): number {
    return this.pending.size;
  }

  decode(url: string, transform: PointTransform, grid: { bbox: Bbox; res: number }): DecodeJob {
    const id = this.nextId++;
    let w = 0;
    for (let i = 1; i < this.load.length; i++) if (this.load[i]! < this.load[w]!) w = i;
    const promise = new Promise<DecodeResult>((resolve, reject) => {
      this.pending.set(id, { worker: w, resolve, reject });
    });
    this.load[w]!++;
    this.post(w, { type: 'decode', id, url, transform, grid });
    return { promise, cancel: () => this.pending.has(id) && this.post(w, { type: 'cancel', id }) };
  }

  dispose(): void {
    for (const w of this.workers) w.terminate();
    for (const p of this.pending.values()) p.reject(new AbortedError());
    this.pending.clear();
  }

  private post(worker: number, msg: WorkerRequest): void {
    this.workers[worker]!.postMessage(msg);
  }

  private onMessage(worker: number, msg: WorkerResponse): void {
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    this.load[worker]!--;
    if (msg.type === 'result') p.resolve(msg);
    else p.reject(msg.aborted ? new AbortedError() : new Error(msg.message));
  }

  private failWorker(worker: number, err: Error): void {
    for (const [id, p] of this.pending) {
      if (p.worker !== worker) continue;
      this.pending.delete(id);
      this.load[worker]!--;
      p.reject(err);
    }
  }
}
