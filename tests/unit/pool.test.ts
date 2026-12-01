import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TransientError } from '../../src/net/http';
import { AbortedError, DecodePool, PermanentDecodeError, type WorkerLike } from '../../src/worker/pool';
import type { WorkerRequest, WorkerResponse } from '../../src/worker/protocol';

/** A worker that records requests; the test answers for it. */
class FakeWorker implements WorkerLike {
  onmessage: ((ev: MessageEvent<WorkerResponse>) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  readonly sent: WorkerRequest[] = [];
  terminated = false;
  /** False: the worker ignores pings (a blocked event loop). */
  answersPings = true;
  postMessage(msg: WorkerRequest): void {
    if (this.terminated) return;
    this.sent.push(msg);
    if (msg.type === 'ping' && this.answersPings) queueMicrotask(() => this.answer({ type: 'pong', id: msg.id }));
  }
  terminate(): void {
    this.terminated = true;
  }
  answer(msg: WorkerResponse): void {
    this.onmessage?.({ data: msg } as MessageEvent<WorkerResponse>);
  }
  crash(): void {
    this.onerror?.({ message: 'boom', preventDefault: () => {} } as ErrorEvent);
  }
  lastDecodeId(): number {
    const d = this.sent.filter((m) => m.type === 'decode').at(-1);
    return d!.id;
  }
}

const transform = { originX: 0, originY: 0, groundScale: 1 };
const grid = { bbox: [0, 0, 1, 1] as const, res: 8 };

function makePool(size = 1) {
  const workers: FakeWorker[] = [];
  const pool = new DecodePool(
    size,
    () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    { jobTimeoutMs: 30_000, pingTimeoutMs: 5000, maxRespawns: 3 },
  );
  return { pool, workers };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('DecodePool', () => {
  it('maps worker errors to transient, permanent and aborted errors', async () => {
    const { pool, workers } = makePool();
    const w = workers[0]!;
    const a = pool.decode('a', transform, grid).promise;
    w.answer({ type: 'error', id: w.lastDecodeId(), message: 'HTTP 503', aborted: false, transient: true });
    await expect(a).rejects.toBeInstanceOf(TransientError);
    const b = pool.decode('b', transform, grid).promise;
    w.answer({ type: 'error', id: w.lastDecodeId(), message: 'HTTP 404', aborted: false, transient: false });
    await expect(b).rejects.toBeInstanceOf(PermanentDecodeError);
    const c = pool.decode('c', transform, grid).promise;
    w.answer({ type: 'error', id: w.lastDecodeId(), message: 'aborted', aborted: true, transient: false });
    await expect(c).rejects.toBeInstanceOf(AbortedError);
  });

  it('replaces a crashed worker and fails its open jobs as transient', async () => {
    const { pool, workers } = makePool();
    const job = pool.decode('a', transform, grid).promise;
    workers[0]!.crash();
    await expect(job).rejects.toBeInstanceOf(TransientError);
    expect(workers[0]!.terminated).toBe(true);
    expect(workers).toHaveLength(2);
    // The new worker takes the next job.
    pool.decode('b', transform, grid);
    expect(workers[1]!.sent.some((m) => m.type === 'decode' && m.url === 'b')).toBe(true);
  });

  it('times out a hung job and keeps a worker that answers a ping', async () => {
    const { pool, workers } = makePool();
    const job = pool.decode('a', transform, grid).promise;
    const caught = job.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await caught).toBeInstanceOf(TransientError);
    expect(workers[0]!.sent.some((m) => m.type === 'cancel')).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(workers).toHaveLength(1);
  });

  it('keeps a slow job open while progress arrives, and times it out when progress stops', async () => {
    const { pool, workers } = makePool();
    const w = workers[0]!;
    const caught = pool.decode('a', transform, grid).promise.catch((e: unknown) => e);
    const id = w.lastDecodeId();
    // 100 s in total, but never 30 s without progress.
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(20_000);
      w.answer({ type: 'progress', id });
    }
    expect(w.sent.some((m) => m.type === 'cancel')).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await caught).toBeInstanceOf(TransientError);
    expect(w.sent.some((m) => m.type === 'cancel' && m.id === id)).toBe(true);
  });

  it('ignores progress for a job that is already finished', async () => {
    const { pool, workers } = makePool();
    const w = workers[0]!;
    const job = pool.decode('a', transform, grid).promise;
    const id = w.lastDecodeId();
    w.answer({ type: 'error', id, message: 'HTTP 404', aborted: false, transient: false });
    await expect(job).rejects.toBeInstanceOf(PermanentDecodeError);
    w.answer({ type: 'progress', id });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.sent.some((m) => m.type === 'cancel')).toBe(false);
  });

  it('replaces a worker with a blocked event loop', async () => {
    const { pool, workers } = makePool();
    workers[0]!.answersPings = false;
    const other = pool.decode('a', transform, grid).promise.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    await other;
    await vi.advanceTimersByTimeAsync(5000);
    expect(workers[0]!.terminated).toBe(true);
    expect(workers).toHaveLength(2);
  });

  it('frees the slot of a finished job: a crash after it fails nothing', async () => {
    const { pool, workers } = makePool();
    const job = pool.decode('a', transform, grid).promise;
    const w = workers[0]!;
    w.answer({ type: 'error', id: w.lastDecodeId(), message: 'x', aborted: false, transient: false });
    await expect(job).rejects.toBeInstanceOf(PermanentDecodeError);
    w.crash();
    expect(workers).toHaveLength(2);
  });

  it('fails jobs as permanent when workers fail to start again and again', async () => {
    const { pool, workers } = makePool();
    for (let i = 0; i < 4; i++) workers.at(-1)!.crash();
    expect(workers).toHaveLength(4);
    await expect(pool.decode('a', transform, grid).promise).rejects.toBeInstanceOf(PermanentDecodeError);
  });
});
