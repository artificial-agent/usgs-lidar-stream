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

const controllers = new Map<number, AbortController>();

function reply(msg: WorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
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
    const bytes = new Uint8Array(await res.arrayBuffer());
    const t1 = performance.now();
    stage = 'decode';
    const lp = await getLazPerf();
    const t = req.transform;
    const raw = decodeLaz(lp, bytes, t);
    const points = { ...raw, shade: shadePoints(raw.positions, req.grid.res * 2) };
    const occupancy = occupancyRaster([{ ...points, originX: t.originX, originY: t.originY, groundScale: t.groundScale }], req.grid.bbox, req.grid.res);
    const t2 = performance.now();
    reply({ type: 'result', id, points, occupancy, bytes: bytes.byteLength, fetchMs: t1 - t0, decodeMs: t2 - t1 }, transferList(points, occupancy));
  } catch (err) {
    const aborted = ctrl.signal.aborted;
    if (stage === 'decode') lazPerf = null;
    reply({ type: 'error', id, message: err instanceof Error ? err.message : String(err), aborted, transient: stage === 'fetch' && isTransient(err) });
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
