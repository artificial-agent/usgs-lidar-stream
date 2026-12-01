import { compareProjects, projectsInView, type Catalog, type ProjectEntry } from '../catalog/catalog';
import { planEviction, planRequests } from '../cache/plan';
import type { PlacedPoints } from '../color/range';
import { nodeBounds, parseHierarchy, parseKey, ROOT_KEY } from '../ept/hierarchy';
import { parseEptMetadata } from '../ept/metadata';
import type { Bounds3, EptMetadata } from '../ept/types';
import { groundScale, mercatorToLngLat } from '../geo/mercator';
import { bboxIntersects, type Bbox } from '../geo/polygon';
import type { ShadedPoints } from '../las/points';
import { selectNodes, type CameraState, type ProjectLod, type Selection } from '../lod/select';
import { isTransient, TransientError, type FetchJson } from '../net/http';
import { isBlocked, nextRetryAt, recordFailure, type FailureRecord } from '../net/retry';
import {
  contributes,
  coverageFromTiles,
  coveredFraction,
  hideMask,
  maskHash,
  nodeSpacing,
  occupancyRes,
  type OccupancyTile,
} from '../overlap/occupancy';
import { AbortedError, type DecodeJob, type Decoder } from '../worker/pool';

export interface EngineOptions {
  /** Resident points (cache) and selected points (view) both stay under this. */
  pointBudget: number;
  maxConcurrent: number;
  /** Screen-space error target in pixels. */
  targetPx: number;
  maxActiveProjects: number;
  /** Below this map zoom, no project is active (footprints only). */
  minZoom: number;
  maxNodes: number;
  /** A node is skipped when newer loaded data covers at least this fraction of it. */
  coveredSkip: number;
  /** Visit-order factor for a project that has a newer project overlapping it in view. */
  olderPriority: number;
  /** Most subtree hierarchy files in flight. */
  maxHierarchyInFlight: number;
  /** Most projects kept in memory (metadata and hierarchy); inactive ones go first. */
  maxProjects: number;
}

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  pointBudget: 5_000_000,
  maxConcurrent: 8,
  targetPx: 2,
  maxActiveProjects: 24,
  minZoom: 9,
  maxNodes: 3000,
  coveredSkip: 0.98,
  olderPriority: 0.25,
  maxHierarchyInFlight: 4,
  maxProjects: 32,
};

/** Side effects the engine uses; injected so that tests can replace them. */
export interface EngineDeps {
  readonly fetchJson: FetchJson;
  readonly decoder: Decoder;
  /** Milliseconds, monotonic. */
  readonly now: () => number;
}

export interface ViewInput {
  readonly camera: CameraState;
  readonly bbox: Bbox;
  readonly zoom: number;
}

export interface LoadedNode {
  /** `${projectId}/${key}` */
  readonly gkey: string;
  readonly projectId: number;
  readonly key: string;
  readonly depth: number;
  readonly points: ShadedPoints;
  readonly originLngLat: readonly [number, number];
  readonly originX: number;
  readonly originY: number;
  readonly groundScale: number;
  readonly bounds: Bounds3;
  /** Point spacing in EPSG:3857 metres. */
  readonly spacing: number;
  /** Where this node has points, at two point spacings per cell. */
  readonly tile: OccupancyTile;
  readonly hasRgb: boolean;
  lastUsed: number;
}

/** Cells of a node where newer projects have loaded data. */
export interface Coverage {
  /** Set of contributing newer nodes; the mask is recomputed when it changes. */
  readonly sig: string;
  /** Hash of the mask; changes only when the covered cells change. */
  readonly maskHash: number;
  readonly bbox: Bbox;
  readonly res: number;
  readonly mask: Uint8Array;
  readonly fraction: number;
}

type ProjectState =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | {
      readonly status: 'ready';
      readonly meta: EptMetadata;
      /** Grows as subtree files arrive; the engine owns it and changes it in place (a copy per merge costs O(n^2)). */
      readonly hierarchy: Map<string, number>;
      readonly subtreesLoading: Set<string>;
      /** Ids of higher-priority projects whose bbox meets this one. */
      readonly rivals: ReadonlySet<number>;
    };

export interface EngineStats {
  pointsResident: number;
  pointsRendered: number;
  nodesRendered: number;
  nodesResident: number;
  inFlight: number;
  hierarchyInFlight: number;
  bytesFetched: number;
  nodesSkippedCovered: number;
  activeProjects: string[];
  projectsLoading: number;
  firstPointsMs: number | null;
  /** Wanted resources that wait for a retry after a transient failure. */
  retryPending: number;
  settled: boolean;
  errors: string[];
}

/** Keys of the failure records: one namespace per resource type. */
const projectFailKey = (pid: number): string => `p:${pid}`;
const subtreeFailKey = (pid: number, key: string): string => `h:${pid}/${key}`;
const nodeFailKey = (gkey: string): string => `n:${gkey}`;
/** Most permanent failure records kept; the oldest go first. */
const MAX_PERMANENT_FAILURES = 5000;

const gk = (pid: number, key: string): string => `${pid}/${key}`;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function placed(n: LoadedNode): PlacedPoints {
  return {
    positions: n.points.positions,
    classification: n.points.classification,
    originX: n.originX,
    originY: n.originY,
    groundScale: n.groundScale,
  };
}

/**
 * Streaming state machine. Owns the side effects (fetches, worker jobs, cache);
 * each decision comes from a pure function: selectNodes, planRequests,
 * planEviction, coverageFromTiles, recordFailure.
 *
 * A transient failure (network, HTTP 5xx, timeout) is retried with an
 * exponential backoff; a permanent failure (HTTP 4xx, bad data) is not.
 */
export class StreamEngine {
  readonly stats: EngineStats = {
    pointsResident: 0,
    pointsRendered: 0,
    nodesRendered: 0,
    nodesResident: 0,
    inFlight: 0,
    hierarchyInFlight: 0,
    bytesFetched: 0,
    nodesSkippedCovered: 0,
    activeProjects: [],
    projectsLoading: 0,
    firstPointsMs: null,
    retryPending: 0,
    settled: false,
    errors: [],
  };
  private readonly byId: ReadonlyMap<number, ProjectEntry>;
  private readonly projects = new Map<number, ProjectState>();
  private readonly cache = new Map<string, LoadedNode>();
  private readonly inFlight = new Map<string, DecodeJob>();
  private readonly coverageCache = new Map<string, Coverage | null>();
  /** Coverage keys read in the current update; the others leave the cache. */
  private coverageTouched = new Set<string>();
  /** Coverage of the rendered nodes, computed once per update. */
  private renderCoverage = new Map<string, Coverage | null>();
  private readonly failures = new Map<string, FailureRecord>();
  private readonly lastActive = new Map<number, number>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private rendered: LoadedNode[] = [];
  private lastSelection: Selection = { nodes: [], needHierarchy: [], totalPoints: 0 };
  private view: ViewInput | null = null;
  private tick = 0;
  private pendingUpdate: ReturnType<typeof setTimeout> | null = null;
  /** Cached nodes per project, rebuilt each update. */
  private cachedByProject = new Map<number, LoadedNode[]>();

  constructor(
    private readonly catalog: Catalog,
    private readonly deps: EngineDeps,
    private opts: EngineOptions,
    private readonly onChange: () => void,
  ) {
    this.byId = new Map(catalog.map((p) => [p.id, p]));
  }

  get renderedNodes(): readonly LoadedNode[] {
    return this.rendered;
  }

  get selection(): Selection {
    return this.lastSelection;
  }

  get options(): EngineOptions {
    return this.opts;
  }

  /** Overlap coverage of a rendered node by newer data, or null when no newer data meets it. */
  coverageOf(n: LoadedNode): Coverage | null {
    return this.renderCoverage.get(n.gkey) ?? null;
  }

  /** Number of projects with metadata in memory (for tests and diagnostics). */
  get projectCount(): number {
    return this.projects.size;
  }

  /** Number of cached overlap coverages (for tests and diagnostics). */
  get coverageCount(): number {
    return this.coverageCache.size;
  }

  setOptions(o: Partial<EngineOptions>): void {
    this.opts = { ...this.opts, ...o };
    this.update();
  }

  setView(v: ViewInput): void {
    this.view = v;
    this.update();
  }

  /** Runs one selection/plan/apply step for the current view. */
  update(): void {
    if (this.pendingUpdate) {
      clearTimeout(this.pendingUpdate);
      this.pendingUpdate = null;
    }
    const v = this.view;
    if (!v) return;
    this.tick++;
    const now = this.deps.now();
    const o = this.opts;
    this.indexCache();
    this.coverageTouched = new Set();

    const active = v.zoom >= o.minZoom ? projectsInView(this.catalog, v.bbox, o.maxActiveProjects) : [];
    let retryPending = 0;
    for (const p of active) {
      this.lastActive.set(p.id, this.tick);
      const st = this.projects.get(p.id);
      if (st && st.status !== 'failed') continue;
      if (!isBlocked(this.failures.get(projectFailKey(p.id)), now)) void this.loadProject(p);
      else if (!this.failures.get(projectFailKey(p.id))!.permanent) retryPending++;
    }
    const activeIds = new Set(active.map((p) => p.id));

    const lods: ProjectLod[] = [];
    const older = new Set<number>();
    for (const p of active) {
      const s = this.projects.get(p.id);
      if (s?.status !== 'ready') continue;
      lods.push({ id: p.id, cube: s.meta.bounds, span: s.meta.span, hierarchy: s.hierarchy });
      if ([...s.rivals].some((r) => activeIds.has(r))) older.add(p.id);
    }
    let skipped = 0;
    const sel = selectNodes(lods, v.camera, {
      targetPx: o.targetPx,
      pointBudget: o.pointBudget,
      maxNodes: o.maxNodes,
      isCovered: (pid, key, b) => {
        const c = older.has(pid) ? this.coverage(pid, key, b, parseKey(key).d) : null;
        const hit = c !== null && c.fraction >= o.coveredSkip;
        if (hit) skipped++;
        return hit;
      },
      priorityScale: (pid) => (older.has(pid) ? o.olderPriority : 1),
    });
    this.lastSelection = sel;

    // Subtree hierarchy files, most urgent first.
    const wanted = new Set<string>(active.map((p) => projectFailKey(p.id)));
    for (const n of sel.needHierarchy) {
      const fk = subtreeFailKey(n.projectId, n.key);
      wanted.add(fk);
      if (isBlocked(this.failures.get(fk), now)) {
        retryPending++;
        continue;
      }
      if (this.stats.hierarchyInFlight < o.maxHierarchyInFlight) void this.loadSubtree(n.projectId, n.key);
    }

    const desired: string[] = [];
    for (const n of sel.nodes) {
      const k = gk(n.projectId, n.key);
      const fk = nodeFailKey(k);
      wanted.add(fk);
      const f = this.failures.get(fk);
      if (!isBlocked(f, now)) desired.push(k);
      else if (!f!.permanent && !this.cache.has(k)) retryPending++;
    }
    const desiredSet = new Set(desired);
    const plan = planRequests(desired, new Set(this.cache.keys()), new Set(this.inFlight.keys()), o.maxConcurrent);
    for (const k of plan.cancel) this.inFlight.get(k)?.cancel();
    for (const k of plan.start) this.startNode(k);

    for (const k of planEviction(
      [...this.cache.values()].map((e) => ({
        key: e.gkey,
        points: e.points.count,
        lastUsed: desiredSet.has(e.gkey) ? this.tick : e.lastUsed,
      })),
      desiredSet,
      o.pointBudget,
    )) {
      this.cache.delete(k);
    }
    const rendered: LoadedNode[] = [];
    for (const k of desired) {
      const e = this.cache.get(k);
      if (!e) continue;
      e.lastUsed = this.tick;
      rendered.push(e);
    }
    this.rendered = rendered;
    this.indexCache();
    this.renderCoverage = new Map(rendered.map((e) => [e.gkey, this.coverage(e.projectId, e.key, e.bounds, e.depth)]));
    for (const k of this.coverageCache.keys()) if (!this.coverageTouched.has(k)) this.coverageCache.delete(k);
    this.pruneFailures(wanted, now);
    this.pruneProjects(activeIds);
    this.scheduleRetry(now);

    const s = this.stats;
    s.activeProjects = active.map((p) => p.name);
    s.projectsLoading = active.filter((p) => this.projects.get(p.id)?.status === 'loading').length;
    s.nodesRendered = rendered.length;
    s.pointsRendered = rendered.reduce((a, e) => a + e.points.count, 0);
    s.nodesResident = this.cache.size;
    s.pointsResident = [...this.cache.values()].reduce((a, e) => a + e.points.count, 0);
    s.inFlight = this.inFlight.size;
    s.nodesSkippedCovered = skipped;
    s.retryPending = retryPending;
    const waitsForHierarchy = sel.needHierarchy.some((n) => !this.failures.get(subtreeFailKey(n.projectId, n.key))?.permanent);
    s.settled =
      this.inFlight.size === 0 &&
      s.hierarchyInFlight === 0 &&
      s.projectsLoading === 0 &&
      plan.start.length === 0 &&
      !waitsForHierarchy &&
      retryPending === 0;
    this.onChange();
  }

  /**
   * Drops transient failure records of resources that the view no longer
   * wants (they start again at the first backoff step), and the oldest
   * permanent records above the limit.
   */
  private pruneFailures(wanted: ReadonlySet<string>, now: number): void {
    let permanent = 0;
    for (const [k, f] of this.failures) {
      if (f.permanent) permanent++;
      else if (!wanted.has(k) && now >= f.retryAt) this.failures.delete(k);
    }
    for (const [k, f] of this.failures) {
      if (permanent <= MAX_PERMANENT_FAILURES) break;
      if (!f.permanent) continue;
      this.failures.delete(k);
      permanent--;
    }
  }

  /** Keeps at most maxProjects project states: inactive projects without cached nodes go first, least recently active first. */
  private pruneProjects(active: ReadonlySet<number>): void {
    const excess = this.projects.size - this.opts.maxProjects;
    if (excess <= 0) return;
    const idle = [...this.projects.keys()]
      .filter((id) => !active.has(id) && !this.cachedByProject.has(id) && this.projects.get(id)?.status !== 'loading')
      .sort((a, b) => (this.lastActive.get(a) ?? 0) - (this.lastActive.get(b) ?? 0));
    for (const id of idle.slice(0, excess)) {
      this.projects.delete(id);
      this.lastActive.delete(id);
    }
  }

  /** One timer for the earliest retry of a wanted resource. */
  private scheduleRetry(now: number): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const at = nextRetryAt(this.failures.values(), now);
    if (at === null) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.update();
    }, at - now);
  }

  /** Records a failure; reports the first failure of a resource and each permanent one. */
  private fail(key: string, what: string, e: unknown, transient: boolean): void {
    const f = recordFailure(this.failures.get(key), this.deps.now(), transient, message(e));
    this.failures.set(key, f);
    if (f.permanent || f.attempts === 1) this.error(`${what}: ${f.message}${f.permanent ? '' : ' (retry with backoff)'}`);
  }

  private indexCache(): void {
    const m = new Map<number, LoadedNode[]>();
    for (const e of this.cache.values()) {
      const l = m.get(e.projectId);
      if (l) l.push(e);
      else m.set(e.projectId, [e]);
    }
    this.cachedByProject = m;
  }

  /**
   * Occupancy of newer loaded data over one node, cached per node and
   * recomputed only when the set of contributing newer nodes changes.
   */
  private coverage(pid: number, key: string, b: Bounds3, depth: number): Coverage | null {
    const s = this.projects.get(pid);
    if (s?.status !== 'ready' || s.rivals.size === 0) return null;
    const cell = 2 * nodeSpacing(s.meta.bounds, s.meta.span, depth);
    const box: Bbox = [b[0], b[1], b[3], b[4]];
    const contributors: LoadedNode[] = [];
    for (const r of s.rivals) {
      for (const e of this.cachedByProject.get(r) ?? []) {
        if (e.points.count > 0 && contributes(e.spacing, cell) && bboxIntersects([e.bounds[0], e.bounds[1], e.bounds[3], e.bounds[4]], box))
          contributors.push(e);
      }
    }
    const k = gk(pid, key);
    this.coverageTouched.add(k);
    if (contributors.length === 0) {
      this.coverageCache.set(k, null);
      return null;
    }
    const sig = contributors.map((e) => e.gkey).join(',');
    const hit = this.coverageCache.get(k);
    if (hit && hit.sig === sig) return hit;
    const res = occupancyRes(s.meta.span);
    const mask = hideMask(
      coverageFromTiles(
        contributors.map((e) => e.tile),
        box,
        res,
      ),
      res,
    );
    const c: Coverage = { sig, maskHash: maskHash(mask), bbox: box, res, mask, fraction: coveredFraction(mask) };
    this.coverageCache.set(k, c);
    return c;
  }

  /** Coalesces updates triggered by arriving data. */
  private scheduleUpdate(): void {
    if (this.pendingUpdate) return;
    this.pendingUpdate = setTimeout(() => {
      this.pendingUpdate = null;
      this.update();
    }, 30);
  }

  private error(msg: string): void {
    this.stats.errors.push(msg);
    if (this.stats.errors.length > 50) this.stats.errors.shift();
    console.warn(msg);
  }

  private async loadProject(p: ProjectEntry): Promise<void> {
    this.projects.set(p.id, { status: 'loading' });
    const fk = projectFailKey(p.id);
    let transient = false;
    try {
      let meta: EptMetadata;
      let root: Map<string, number>;
      try {
        meta = parseEptMetadata(await this.deps.fetchJson(`${p.baseUrl}/ept.json`));
        root = parseHierarchy(await this.deps.fetchJson(`${p.baseUrl}/ept-hierarchy/${ROOT_KEY}.json`));
      } catch (e) {
        transient = isTransient(e);
        throw e;
      }
      if (meta.dataType !== 'laszip') throw new Error(`dataType ${meta.dataType} is not supported`);
      if (meta.srsHorizontal !== '3857') throw new Error(`SRS ${String(meta.srsHorizontal)} is not EPSG:3857`);
      const rivals = new Set(
        this.catalog.filter((q) => q.id !== p.id && compareProjects(q, p) < 0 && bboxIntersects(q.bbox, p.bbox)).map((q) => q.id),
      );
      this.projects.set(p.id, { status: 'ready', meta, hierarchy: root, subtreesLoading: new Set(), rivals });
      this.failures.delete(fk);
    } catch (e) {
      this.projects.set(p.id, { status: 'failed' });
      this.fail(fk, p.name, e, transient);
    }
    this.scheduleUpdate();
  }

  private async loadSubtree(pid: number, key: string): Promise<void> {
    const s = this.projects.get(pid);
    const p = this.byId.get(pid);
    if (s?.status !== 'ready' || !p || s.subtreesLoading.has(key)) return;
    s.subtreesLoading.add(key);
    this.stats.hierarchyInFlight++;
    const fk = subtreeFailKey(pid, key);
    try {
      const sub = parseHierarchy(await this.deps.fetchJson(`${p.baseUrl}/ept-hierarchy/${key}.json`));
      for (const [k, n] of sub) s.hierarchy.set(k, n);
      this.failures.delete(fk);
    } catch (e) {
      const transient = isTransient(e);
      this.fail(fk, `${p.name} hierarchy ${key}`, e, transient);
      // A subtree that cannot load counts as empty, so the selection stops to ask for it.
      if (!transient) s.hierarchy.set(key, 0);
    } finally {
      s.subtreesLoading.delete(key);
      this.stats.hierarchyInFlight--;
      this.scheduleUpdate();
    }
  }

  private startNode(gkey: string): void {
    const slash = gkey.indexOf('/');
    const pid = Number(gkey.slice(0, slash));
    const key = gkey.slice(slash + 1);
    const p = this.byId.get(pid);
    const s = this.projects.get(pid);
    if (!p || s?.status !== 'ready') return;
    const k = parseKey(key);
    const b = nodeBounds(s.meta.bounds, k);
    const ox = (b[0] + b[3]) / 2;
    const oy = (b[1] + b[4]) / 2;
    const origin = mercatorToLngLat(ox, oy);
    const gs = groundScale(origin[1]);
    const grid = { bbox: [b[0], b[1], b[3], b[4]] as Bbox, res: occupancyRes(s.meta.span) };
    const job = this.deps.decoder.decode(`${p.baseUrl}/ept-data/${key}.laz`, { originX: ox, originY: oy, groundScale: gs }, grid);
    this.inFlight.set(gkey, job);
    job.promise
      .then((r) => {
        this.stats.bytesFetched += r.bytes;
        this.cache.set(gkey, {
          gkey,
          projectId: pid,
          key,
          depth: k.d,
          points: r.points,
          originLngLat: origin,
          originX: ox,
          originY: oy,
          groundScale: gs,
          bounds: b,
          spacing: nodeSpacing(s.meta.bounds, s.meta.span, k.d),
          tile: { bbox: grid.bbox, res: grid.res, occ: r.occupancy },
          hasRgb: r.points.rgb !== null,
          lastUsed: this.tick,
        });
        this.failures.delete(nodeFailKey(gkey));
        if (r.points.count > 0) this.stats.firstPointsMs ??= this.deps.now();
      })
      .catch((e: unknown) => {
        if (e instanceof AbortedError) return;
        this.fail(nodeFailKey(gkey), `${p.name} ${key}`, e, e instanceof TransientError);
      })
      .finally(() => {
        this.inFlight.delete(gkey);
        this.scheduleUpdate();
      });
  }
}
