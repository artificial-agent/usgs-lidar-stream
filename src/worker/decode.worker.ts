/// <reference lib="webworker" />
import createLazPerf from 'laz-perf/lib/worker/laz-perf.js';
import wasmUrl from 'laz-perf/lib/worker/laz-perf.wasm?url';
import { decodeLaz } from './lazDecode';
import { occupancyRaster } from '../overlap/occupancy';
import { transferList, type WorkerRequest, type WorkerResponse } from './protocol';

declare const self: DedicatedWorkerGlobalScope;

const lazPerf = createLazPerf({ locateFile: () => wasmUrl });
const controllers = new Map<number, AbortController>();

function reply(msg: WorkerResponse, transfer: Transferable[] = []): void {
  self.postMessage(msg, transfer);
}

async function handleDecode(id: number, url: string, req: Extract<WorkerRequest, { type: 'decode' }>): Promise<void> {
  const ctrl = new AbortController();
  controllers.set(id, ctrl);
  try {
    const t0 = performance.now();
    // Plain GET only: a Range or other custom header triggers a CORS preflight that S3 rejects.
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const t1 = performance.now();
    const points = decodeLaz(await lazPerf, bytes, req.transform);
    const t = req.transform;
    const occupancy = occupancyRaster([{ ...points, originX: t.originX, originY: t.originY, groundScale: t.groundScale }], req.grid.bbox, req.grid.res);
    const t2 = performance.now();
    reply({ type: 'result', id, points, occupancy, bytes: bytes.byteLength, fetchMs: t1 - t0, decodeMs: t2 - t1 }, transferList(points, occupancy));
  } catch (err) {
    const aborted = ctrl.signal.aborted;
    reply({ type: 'error', id, message: err instanceof Error ? err.message : String(err), aborted });
  } finally {
    controllers.delete(id);
  }
}

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type === 'cancel') {
    controllers.get(msg.id)?.abort();
    return;
  }
  void handleDecode(msg.id, msg.url, msg);
};
