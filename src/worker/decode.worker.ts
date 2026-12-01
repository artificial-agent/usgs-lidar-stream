/// <reference lib="webworker" />
import createLazPerf, { type LazPerf } from 'laz-perf/lib/worker/laz-perf.js';
import wasmUrl from 'laz-perf/lib/worker/laz-perf.wasm?url';
import { decodeLaz } from './lazDecode';
import { HttpError, isTransient } from '../net/http';
import { occupancyRaster } from '../overlap/occupancy';
import { shadePoints } from '../color/shade';
import { transferList, type WorkerRequest, type WorkerResponse } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

/** The WASM module; dropped after a decode failure, because a failed module can keep a bad heap state. */
let lazPerf: Promise<LazPerf> | null = null;
function getLazPerf(): Promise<LazPerf> {
  lazPerf ??= createLazPerf({ locateFile: () => wasmUrl }).catch((e: unknown) => {
    lazPerf = null;
    throw e;
  });
  return lazPerf;
}
// Start the WASM download with the worker, not with the first job, so that it overlaps the first node download.
void getLazPerf().catch(() => {});

/** At most one progress message per this time, per job. */
const PROGRESS_MS = 1000;

const controllers = new Map<number, AbortController>();

function reply(msg: WorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}

/** Reads the response body and sends progress messages while bytes arrive, so the pool times out only a stalled download. */
async function readBody(res: Response, id: number): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let last = performance.now();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    const now = performance.now();
    if (now - last >= PROGRESS_MS) {
      last = now;
      reply({ type: 'progress', id });
    }
  }
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

async function handleDecode(req: Extract<WorkerRequest, { type: 'decode' }>): Promise<void> {
  const { id, url } = req;
  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  let stage: 'fetch' | 'decode' = 'fetch';
  try {
    const t0 = performance.now();
    // Plain GET only: a Range or other custom header triggers a CORS preflight that S3 rejects.
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new HttpError(res.status, url);
    reply({ type: 'progress', id });
    const bytes = await readBody(res, id);
    const t1 = performance.now();
    stage = 'decode';
    // The decode gets the full timeout, also after a long download.
    reply({ type: 'progress', id });
    const lp = await getLazPerf();
    const t = req.transform;
    const raw = decodeLaz(lp, bytes, t);
    const points = { ...raw, shade: shadePoints(raw.positions, req.grid.res * 2) };
    const occupancy = occupancyRaster(
      [{ ...points, originX: t.originX, originY: t.originY, groundScale: t.groundScale }],
      req.grid.bbox,
      req.grid.res,
    );
    const t2 = performance.now();
    reply(
      { type: 'result', id, points, occupancy, bytes: bytes.byteLength, fetchMs: t1 - t0, decodeMs: t2 - t1 },
      transferList(points, occupancy),
    );
  } catch (err) {
    const aborted = ctrl.signal.aborted;
    if (stage === 'decode') lazPerf = null;
    reply({
      type: 'error',
      id,
      message: err instanceof Error ? err.message : String(err),
      aborted,
      transient: stage === 'fetch' && isTransient(err),
    });
  } finally {
    controllers.delete(id);
  }
}

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type === 'cancel') controllers.get(msg.id)?.abort();
  else if (msg.type === 'ping') reply({ type: 'pong', id: msg.id });
  else void handleDecode(msg);
};
