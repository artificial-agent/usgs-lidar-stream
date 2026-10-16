import type { Bounds3, Hierarchy } from '../ept/types';

/**
 * Screen-space-error node selection across many EPT projects. Pure.
 *
 * Scene space: EPSG:3857 metres for x and y. Z is converted to the same
 * (Mercator-stretched) unit: z_scene = (z + zShift) * zScale, with
 * zScale = 1 / cos(view latitude). Distances are then isotropic, which a
 * screen-space error needs.
 */
export interface CameraState {
  /** Column-major 4x4: scene space -> clip space. */
  readonly viewProj: ArrayLike<number>;
  /** Camera position in scene space. */
  readonly position: readonly [number, number, number];
  /** Pixels per unit of tan(angle): viewport height / (2 tan(fovy / 2)). */
  readonly focalPx: number;
  readonly zShift: number;
  readonly zScale: number;
}

export interface ProjectLod {
  readonly id: number;
  /** EPT root cube (ept.json "bounds"). */
  readonly cube: Bounds3;
  readonly span: number;
  readonly hierarchy: Hierarchy;
}

export interface SelectOptions {
  /** Refine a node while its point spacing projects to more than this many pixels. */
  readonly targetPx: number;
  /** Total points of all selected nodes. */
  readonly pointBudget: number;
  /** Stop after this many nodes (bounds the draw-call count). */
  readonly maxNodes: number;
  /**
   * True when higher-priority projects cover the whole node footprint.
   * Such a node and its subtree would show no points, so they are skipped.
   */
  readonly isCovered?: (projectId: number, key: string, bounds: Bounds3) => boolean;
  /**
   * Multiplier on the visit order (not on refinement) per project. A value
   * below 1 makes a project wait for others: older data under newer data.
   */
  readonly priorityScale?: (projectId: number) => number;
}

export interface SelectedNode {
  readonly projectId: number;
  readonly key: string;
  readonly count: number;
  /** Projected point spacing in pixels; higher means more urgent. */
  readonly sse: number;
}

export interface Selection {
  readonly nodes: readonly SelectedNode[];
  /** Nodes whose hierarchy lives in a separate file (count -1) that the view needs. */
  readonly needHierarchy: readonly SelectedNode[];
  readonly totalPoints: number;
}

interface Candidate {
  readonly projectId: number;
  readonly key: string;
  readonly d: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly count: number;
  readonly sse: number;
  /** Heap key: sse times the project priority scale. */
  readonly priority: number;
}

/** Corners of a node box in scene space, transformed to clip space; true when all lie outside one plane. */
export function isCulled(b: Bounds3, cam: CameraState): boolean {
  const m = cam.viewProj;
  let outL = 0;
  let outR = 0;
  let outB = 0;
  let outT = 0;
  let outN = 0;
  let outF = 0;
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? b[3] : b[0];
    const y = c & 2 ? b[4] : b[1];
    const z = ((c & 4 ? b[5] : b[2]) + cam.zShift) * cam.zScale;
    const cx = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    const cy = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    const cz = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
    const cw = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
    if (cx < -cw) outL++;
    if (cx > cw) outR++;
    if (cy < -cw) outB++;
    if (cy > cw) outT++;
    if (cz < -cw) outN++;
    if (cz > cw) outF++;
  }
  return outL === 8 || outR === 8 || outB === 8 || outT === 8 || outN === 8 || outF === 8;
}

/** Distance from the camera to the closest point of a node box, in scene units. */
export function distanceToBox(b: Bounds3, cam: CameraState): number {
  const [px, py, pz] = cam.position;
  const z0 = (b[2] + cam.zShift) * cam.zScale;
  const z1 = (b[5] + cam.zShift) * cam.zScale;
  const dx = Math.max(b[0] - px, 0, px - b[3]);
  const dy = Math.max(b[1] - py, 0, py - b[4]);
  const dz = Math.max(z0 - pz, 0, pz - z1);
  return Math.hypot(dx, dy, dz);
}

function boundsOf(cube: Bounds3, d: number, x: number, y: number, z: number): Bounds3 {
  const n = 2 ** d;
  const sx = (cube[3] - cube[0]) / n;
  const sy = (cube[4] - cube[1]) / n;
  const sz = (cube[5] - cube[2]) / n;
  return [cube[0] + x * sx, cube[1] + y * sy, cube[2] + z * sz, cube[0] + (x + 1) * sx, cube[1] + (y + 1) * sy, cube[2] + (z + 1) * sz];
}

/** Projected point spacing of a node, in pixels. A camera inside the box gives Infinity. */
export function nodeSse(cube: Bounds3, span: number, d: number, b: Bounds3, cam: CameraState): number {
  const spacing = (cube[3] - cube[0]) / 2 ** d / span;
  const dist = distanceToBox(b, cam);
  return dist <= 0 ? Infinity : (spacing / dist) * cam.focalPx;
}

/** Binary max-heap on priority. */
class Heap {
  private readonly a: Candidate[] = [];
  get size(): number {
    return this.a.length;
  }
  push(c: Candidate): void {
    const a = this.a;
    a.push(c);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p]!.priority >= a[i]!.priority) break;
      [a[p], a[i]] = [a[i]!, a[p]!];
      i = p;
    }
  }
  pop(): Candidate | undefined {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0 && last) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l]!.priority > a[m]!.priority) m = l;
        if (r < a.length && a[r]!.priority > a[m]!.priority) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i]!, a[m]!];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Picks the nodes to show. Visits nodes in order of decreasing screen-space
 * error (times the project priority scale) across all projects, so the point budget goes to the coarsest-looking
 * parts of the view first. A child is a candidate only when its parent is
 * selected and still too coarse (EPT levels are additive: a node shows only
 * with all its ancestors).
 */
export function selectNodes(projects: readonly ProjectLod[], cam: CameraState, opts: SelectOptions): Selection {
  const heap = new Heap();
  const byId = new Map(projects.map((p) => [p.id, p]));
  const consider = (p: ProjectLod, d: number, x: number, y: number, z: number): void => {
    const key = `${d}-${x}-${y}-${z}`;
    const count = p.hierarchy.get(key);
    if (count === undefined || count === 0) return;
    const b = boundsOf(p.cube, d, x, y, z);
    if (isCulled(b, cam)) return;
    if (opts.isCovered?.(p.id, key, b)) return;
    const sse = nodeSse(p.cube, p.span, d, b, cam);
    heap.push({ projectId: p.id, key, d, x, y, z, count, sse, priority: sse * (opts.priorityScale?.(p.id) ?? 1) });
  };
  for (const p of projects) consider(p, 0, 0, 0, 0);

  const nodes: SelectedNode[] = [];
  const needHierarchy: SelectedNode[] = [];
  let total = 0;
  while (heap.size > 0 && nodes.length < opts.maxNodes) {
    const c = heap.pop()!;
    const sel = { projectId: c.projectId, key: c.key, count: c.count, sse: c.sse };
    if (c.count < 0) {
      needHierarchy.push(sel);
      continue;
    }
    // Skip (not stop): a smaller node further down the heap can still fit.
    if (total + c.count > opts.pointBudget) continue;
    nodes.push(sel);
    total += c.count;
    if (c.sse > opts.targetPx) {
      const p = byId.get(c.projectId)!;
      for (let i = 0; i < 8; i++) consider(p, c.d + 1, c.x * 2 + (i & 1), c.y * 2 + ((i >> 1) & 1), c.z * 2 + ((i >> 2) & 1));
    }
  }
  return { nodes, needHierarchy, totalPoints: total };
}
