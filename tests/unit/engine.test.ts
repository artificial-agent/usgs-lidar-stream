import { WebMercatorViewport } from '@deck.gl/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUCKET_URL, parseCatalog, type Catalog } from '../../src/catalog/catalog';
import { DEFAULT_ENGINE_OPTIONS, StreamEngine, type EngineOptions, type ViewInput } from '../../src/engine/engine';
import { lngLatToMercator } from '../../src/geo/mercator';
import type { ShadedPoints } from '../../src/las/points';
import { HttpError, TransientError } from '../../src/net/http';
import { cameraFromViewport, viewBboxMercator } from '../../src/render/camera';
import type { DecodeResult } from '../../src/worker/protocol';
import { PermanentDecodeError, type DecodeJob, type Decoder } from '../../src/worker/pool';

interface Project {
  readonly id: number;
  readonly name: string;
  readonly lng: number;
  readonly lat: number;
}

const DENVER_NEW: Project = { id: 1, name: 'CO_New_2020', lng: -105, lat: 39.7 };
const DENVER_OLD: Project = { id: 2, name: 'CO_Old_2010', lng: -105, lat: 39.7 };
const BOULDER: Project = { id: 3, name: 'CO_Boulder_2015', lng: -105.27, lat: 40.02 };
const DURANGO: Project = { id: 4, name: 'CO_Durango_2018', lng: -107.88, lat: 37.27 };

const base = (p: Project): string => `${BUCKET_URL}${p.name}`;

function catalogOf(ps: readonly Project[]): Catalog {
  const d = 0.1;
  return parseCatalog({
    type: 'FeatureCollection',
    features: ps.map((p) => ({
      type: 'Feature',
      properties: { id: p.id, name: p.name, url: `${base(p)}/ept.json`, count: 1000 },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [p.lng - d, p.lat - d],
            [p.lng + d, p.lat - d],
            [p.lng + d, p.lat + d],
            [p.lng - d, p.lat + d],
            [p.lng - d, p.lat - d],
          ],
        ],
      },
    })),
  });
}

function eptJson(p: Project): unknown {
  const [cx, cy] = lngLatToMercator(p.lng, p.lat);
  const h = 20_000;
  return {
    bounds: [cx - h, cy - h, 1600 - h, cx + h, cy + h, 1600 + h],
    dataType: 'laszip',
    hierarchyType: 'json',
    points: 1000,
    span: 128,
    schema: [{ name: 'X', size: 4, type: 'signed', scale: 0.01, offset: 0 }],
    srs: { authority: 'EPSG', horizontal: '3857' },
    version: '1.1.0',
  };
}

function viewAt(lng: number, lat: number, zoom = 12): ViewInput {
  const vp = new WebMercatorViewport({ longitude: lng, latitude: lat, zoom, pitch: 0, bearing: 0, width: 800, height: 600 });
  return { camera: cameraFromViewport(vp, -1600), bbox: viewBboxMercator(vp), zoom };
}

function points(n: number): ShadedPoints {
  return {
    count: n,
    positions: new Float32Array(n * 3),
    intensity: new Uint16Array(n),
    classification: new Uint8Array(n),
    rgb: null,
    withheld: null,
    legacyClasses: false,
    shade: new Uint8Array(n).fill(255),
    zMin: 0,
    zMax: 0,
  };
}

/** Scripted answers per URL: an Error rejects, any other value resolves. The last answer repeats. */
class FakeFetch {
  readonly calls: string[] = [];
  constructor(private readonly answers: Map<string, unknown[]>) {}
  readonly fetchJson = (url: string): Promise<unknown> => {
    this.calls.push(url);
    const list = this.answers.get(url);
    if (!list || list.length === 0) return Promise.reject(new HttpError(404, url));
    const a = list.length > 1 ? list.shift() : list[0];
    return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
  };
  count(url: string): number {
    return this.calls.filter((c) => c === url).length;
  }
}

interface FakeJob {
  readonly url: string;
  readonly res: number;
  cancelled: boolean;
  resolve(n: number): void;
  reject(e: Error): void;
}

class FakeDecoder implements Decoder {
  readonly jobs: FakeJob[] = [];
  private id = 1;
  decode(url: string, _t: unknown, grid: { res: number }): DecodeJob {
    const id = this.id++;
    let resolve!: (r: DecodeResult) => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<DecodeResult>((a, b) => {
      resolve = a;
      reject = b;
    });
    const job: FakeJob = {
      url,
      res: grid.res,
      cancelled: false,
      resolve: (n) =>
        resolve({
          type: 'result',
          id,
          points: points(n),
          bytes: n * 10,
          fetchMs: 1,
          decodeMs: 1,
          occupancy: new Uint8Array(grid.res * grid.res).fill(1),
        }),
      reject,
    };
    this.jobs.push(job);
    return { promise, cancel: () => (job.cancelled = true) };
  }
  open(): FakeJob[] {
    return this.jobs.filter((j) => !j.cancelled);
  }
  calls(suffix: string): number {
    return this.jobs.filter((j) => j.url.endsWith(suffix)).length;
  }
}

function answersFor(ps: readonly Project[], hierarchy: Record<string, number> = { '0-0-0-0': 1000 }): Map<string, unknown[]> {
  const m = new Map<string, unknown[]>();
  for (const p of ps) {
    m.set(`${base(p)}/ept.json`, [eptJson(p)]);
    m.set(`${base(p)}/ept-hierarchy/0-0-0-0.json`, [hierarchy]);
  }
  return m;
}

function setup(ps: readonly Project[], answers: Map<string, unknown[]>, opts: Partial<EngineOptions> = {}) {
  const fetch = new FakeFetch(answers);
  const decoder = new FakeDecoder();
  const engine = new StreamEngine(
    catalogOf(ps),
    { fetchJson: fetch.fetchJson, decoder, now: () => Date.now() },
    { ...DEFAULT_ENGINE_OPTIONS, ...opts },
    () => {},
  );
  return { fetch, decoder, engine };
}

/** Runs due timers and pending promise callbacks. */
const advance = (ms: number): Promise<void> => vi.advanceTimersByTimeAsync(ms).then(() => undefined);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('StreamEngine retry', () => {
  it('retries a project after HTTP 503 and then streams it', async () => {
    const answers = answersFor([DENVER_NEW]);
    answers.set(`${base(DENVER_NEW)}/ept.json`, [new HttpError(503, 'x'), new HttpError(503, 'x'), eptJson(DENVER_NEW)]);
    const { fetch, decoder, engine } = setup([DENVER_NEW], answers);
    engine.setView(viewAt(-105, 39.7));
    await advance(50);
    expect(engine.stats.retryPending).toBe(1);
    expect(engine.stats.settled).toBe(false);
    await advance(1000);
    expect(fetch.count(`${base(DENVER_NEW)}/ept.json`)).toBe(2);
    // Second backoff step: 2 s.
    await advance(1500);
    expect(fetch.count(`${base(DENVER_NEW)}/ept.json`)).toBe(2);
    await advance(600);
    expect(fetch.count(`${base(DENVER_NEW)}/ept.json`)).toBe(3);
    expect(decoder.calls('/ept-data/0-0-0-0.laz')).toBe(1);
    expect(engine.stats.errors).toHaveLength(1);
  });

  it('does not retry a project after HTTP 404', async () => {
    const answers = answersFor([DENVER_NEW]);
    answers.set(`${base(DENVER_NEW)}/ept.json`, [new HttpError(404, 'x')]);
    const { fetch, engine } = setup([DENVER_NEW], answers);
    engine.setView(viewAt(-105, 39.7));
    await advance(120_000);
    engine.update();
    await advance(10);
    expect(fetch.count(`${base(DENVER_NEW)}/ept.json`)).toBe(1);
    expect(engine.stats.settled).toBe(true);
    expect(engine.stats.errors[0]).toContain('HTTP 404');
  });

  it('retries a node after a transient decode failure, with backoff', async () => {
    const { decoder, engine } = setup([DENVER_NEW], answersFor([DENVER_NEW]));
    engine.setView(viewAt(-105, 39.7));
    await advance(50);
    expect(decoder.jobs).toHaveLength(1);
    decoder.jobs[0]!.reject(new TransientError('HTTP 503'));
    await advance(990);
    expect(decoder.jobs).toHaveLength(1);
    expect(engine.stats.settled).toBe(false);
    await advance(20);
    expect(decoder.jobs).toHaveLength(2);
    decoder.jobs[1]!.resolve(500);
    await advance(50);
    expect(engine.stats.pointsRendered).toBe(500);
    expect(engine.stats.settled).toBe(true);
  });

  it('does not retry a node after a permanent decode failure', async () => {
    const { decoder, engine } = setup([DENVER_NEW], answersFor([DENVER_NEW]));
    engine.setView(viewAt(-105, 39.7));
    await advance(50);
    decoder.jobs[0]!.reject(new PermanentDecodeError('LAS header: missing LASF signature'));
    await advance(120_000);
    engine.update();
    expect(decoder.jobs).toHaveLength(1);
    expect(engine.stats.settled).toBe(true);
  });

  it('keeps a subtree after a transient hierarchy failure and loads it on retry', async () => {
    const answers = answersFor([DENVER_NEW], { '0-0-0-0': 1000, '1-0-0-0': -1, '1-1-0-0': -1, '1-0-1-0': -1, '1-1-1-0': -1 });
    for (const k of ['1-0-0-0', '1-1-0-0', '1-0-1-0', '1-1-1-0']) {
      answers.set(`${base(DENVER_NEW)}/ept-hierarchy/${k}.json`, [new TypeError('Failed to fetch'), { [k]: 800 }]);
    }
    const { decoder, engine } = setup([DENVER_NEW], answers);
    engine.setView(viewAt(-105, 39.7));
    // Project load, then one coalesced update (30 ms) that requests the subtrees, then the failure.
    await advance(100);
    expect(decoder.calls('/ept-data/1-1-1-0.laz')).toBe(0);
    expect(engine.stats.retryPending).toBeGreaterThan(0);
    await advance(1100);
    expect(decoder.calls('/ept-data/1-1-1-0.laz') + decoder.calls('/ept-data/1-0-0-0.laz')).toBeGreaterThan(0);
  });
});

describe('StreamEngine cache', () => {
  it('cancels requests that leave the view', async () => {
    const { decoder, engine } = setup([DENVER_NEW, DURANGO], answersFor([DENVER_NEW, DURANGO]));
    engine.setView(viewAt(-105, 39.7));
    await advance(50);
    expect(decoder.open()).toHaveLength(1);
    engine.setView(viewAt(DURANGO.lng, DURANGO.lat));
    expect(decoder.jobs[0]!.cancelled).toBe(true);
  });

  it('evicts off-screen nodes to stay in the point budget', async () => {
    const { decoder, engine } = setup([DENVER_NEW, DURANGO], answersFor([DENVER_NEW, DURANGO]), { pointBudget: 1000 });
    engine.setView(viewAt(-105, 39.7));
    await advance(50);
    decoder.jobs[0]!.resolve(800);
    await advance(50);
    expect(engine.stats.pointsResident).toBe(800);
    engine.setView(viewAt(DURANGO.lng, DURANGO.lat));
    await advance(50);
    decoder.open().at(-1)!.resolve(700);
    await advance(50);
    expect(engine.stats.pointsResident).toBe(700);
    expect(engine.stats.pointsRendered).toBe(700);
  });

  it('keeps at most maxProjects inactive projects in memory', async () => {
    const all = [DENVER_NEW, BOULDER, DURANGO];
    const { engine } = setup(all, answersFor(all), { maxProjects: 1 });
    for (const p of all) {
      engine.setView(viewAt(p.lng, p.lat));
      await advance(50);
    }
    expect(engine.projectCount).toBe(1);
  });

  it('drops cached overlap coverage when the view moves away', async () => {
    const both = [DENVER_NEW, DENVER_OLD];
    const { decoder, engine } = setup([...both, DURANGO], answersFor([...both, DURANGO]));
    engine.setView(viewAt(-105, 39.7));
    await advance(50);
    for (const j of decoder.open()) j.resolve(1000);
    await advance(50);
    const old = engine.renderedNodes.find((n) => n.projectId === DENVER_OLD.id);
    // The newer project covers the whole older root, so the older root is skipped or fully masked.
    expect(old === undefined || engine.coverageOf(old)?.fraction === 1).toBe(true);
    expect(engine.coverageCount).toBeGreaterThan(0);
    engine.setView(viewAt(DURANGO.lng, DURANGO.lat));
    expect(engine.coverageCount).toBe(0);
  });
});
