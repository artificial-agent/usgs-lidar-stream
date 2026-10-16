import { describe, expect, it } from 'vitest';
import type { Bounds3, Hierarchy } from '../../src/ept/types';
import { distanceToBox, isCulled, nodeSse, selectNodes, type CameraState, type ProjectLod } from '../../src/lod/select';
import { adaptivePointSize } from '../../src/lod/pointSize';

/** Camera at (cx, cy, h) looking straight down, square viewport `px` pixels, vertical fov 60 degrees. */
function topDown(cx: number, cy: number, h: number, px = 1000): CameraState {
  const f = 1 / Math.tan(Math.PI / 6);
  const n = 1;
  const far = 1e7;
  const a = (far + n) / (n - far);
  const b = (2 * far * n) / (n - far);
  // view = translate(-c); looking down -z with +y up. proj * view, column-major.
  const viewProj = [f, 0, 0, 0, 0, f, 0, 0, 0, 0, a, -1, -cx * f, -cy * f, -h * a + b, h];
  return { viewProj, position: [cx, cy, h], focalPx: (f * px) / 2, zShift: 0, zScale: 1 };
}

const cube: Bounds3 = [0, 0, 0, 1024, 1024, 1024];

/** Full octree to `depth`, `count` points per node. */
function fullHierarchy(depth: number, count: number): Hierarchy {
  const h = new Map<string, number>();
  for (let d = 0; d <= depth; d++) {
    const n = 2 ** d;
    for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) h.set(`${d}-${x}-${y}-0`, count);
  }
  return h;
}

const project = (id: number, hierarchy: Hierarchy, c: Bounds3 = cube): ProjectLod => ({ id, cube: c, span: 128, hierarchy });
const opts = { targetPx: 2, pointBudget: 1e9, maxNodes: 10000 };

describe('geometry helpers', () => {
  it('computes the distance to the closest box point', () => {
    const cam = topDown(512, 512, 2000);
    expect(distanceToBox(cube, cam)).toBe(2000 - 1024);
    expect(distanceToBox([2000, 512, 0, 2100, 600, 10], cam)).toBeCloseTo(Math.hypot(1488, 0, 1990));
  });
  it('culls boxes outside the frustum only', () => {
    const cam = topDown(512, 512, 2000);
    expect(isCulled(cube, cam)).toBe(false);
    expect(isCulled([1e6, 1e6, 0, 1e6 + 10, 1e6 + 10, 10], cam)).toBe(true);
    // Behind the camera (above it, the camera looks down).
    expect(isCulled([500, 500, 3000, 520, 520, 3100], cam)).toBe(true);
  });
  it('halves the error per level and grows it as the camera nears', () => {
    const far = topDown(512, 512, 100_000);
    const e0 = nodeSse(cube, 128, 0, cube, far);
    expect(nodeSse(cube, 128, 1, cube, far)).toBeCloseTo(e0 / 2);
    expect(nodeSse(cube, 128, 0, cube, topDown(512, 512, 10_000))).toBeGreaterThan(e0);
  });
});

describe('selectNodes', () => {
  const h = fullHierarchy(4, 100);

  it('selects only the root when the camera is far', () => {
    const s = selectNodes([project(1, h)], topDown(512, 512, 1e6), opts);
    expect(s.nodes.map((n) => n.key)).toEqual(['0-0-0-0']);
  });

  it('refines more as the camera comes closer', () => {
    const counts = [1e5, 3e4, 1e4, 3e3].map((hgt) => selectNodes([project(1, h)], topDown(512, 512, hgt), opts).nodes.length);
    for (let i = 1; i < counts.length; i++) expect(counts[i]!).toBeGreaterThanOrEqual(counts[i - 1]!);
    expect(counts.at(-1)!).toBeGreaterThan(counts[0]!);
  });

  it('refines near the camera more than far from it', () => {
    // Low camera above one corner; the data fills the bottom layer of the cube (z index 0).
    const s = selectNodes([project(1, h)], topDown(50, 50, 150), opts);
    const deep = s.nodes.filter((n) => n.key.startsWith('4-'));
    expect(deep.length).toBeGreaterThan(0);
    for (const n of deep) {
      const [, x, y] = n.key.split('-').map(Number);
      expect(x! + y!).toBeLessThan(16);
    }
  });

  it('always includes each ancestor of a selected node', () => {
    const s = selectNodes([project(1, h)], topDown(300, 700, 1300), opts);
    const keys = new Set(s.nodes.map((n) => n.key));
    for (const n of s.nodes) {
      const [d, x, y, z] = n.key.split('-').map(Number) as [number, number, number, number];
      if (d > 0) expect(keys.has(`${d - 1}-${x >> 1}-${y >> 1}-${z >> 1}`)).toBe(true);
    }
  });

  it('orders nodes by decreasing error', () => {
    const s = selectNodes([project(1, h)], topDown(512, 512, 3000), opts);
    for (let i = 1; i < s.nodes.length; i++) expect(s.nodes[i]!.sse).toBeLessThanOrEqual(s.nodes[i - 1]!.sse);
  });

  it('stays under the point budget', () => {
    const s = selectNodes([project(1, h)], topDown(512, 512, 1100), { ...opts, pointBudget: 1050 });
    expect(s.totalPoints).toBeLessThanOrEqual(1050);
    expect(s.nodes.length).toBe(10);
  });

  it('reports subtree markers instead of selecting them', () => {
    const sub = new Map(h);
    sub.set('1-0-0-0', -1);
    const s = selectNodes([project(1, sub)], topDown(512, 512, 2000), opts);
    expect(s.needHierarchy.map((n) => n.key)).toEqual(['1-0-0-0']);
    expect(s.nodes.some((n) => n.key === '1-0-0-0' || n.key.startsWith('2-0-0-'))).toBe(false);
  });

  it('skips nodes covered by higher-priority projects, with their subtrees', () => {
    const s = selectNodes([project(1, h)], topDown(512, 512, 2000), { ...opts, isCovered: (_pid, key) => key === '1-1-1-0' });
    expect(s.nodes.some((n) => n.key === '1-1-1-0' || n.key.startsWith('2-2-2-') || n.key.startsWith('2-3-3-'))).toBe(false);
    expect(s.nodes.some((n) => n.key === '1-0-0-0')).toBe(true);
  });

  it('shares one budget across projects and culls projects out of view', () => {
    const near = project(1, h);
    const off = project(2, h, [1e6, 1e6, 0, 1e6 + 1024, 1e6 + 1024, 1024]);
    const s = selectNodes([near, off], topDown(512, 512, 3000), opts);
    expect(s.nodes.every((n) => n.projectId === 1)).toBe(true);
  });
});

describe('adaptivePointSize', () => {
  const node = (key: string, sse: number) => ({ projectId: 1, key, count: 10, sse });
  it('keeps the base size when leaves meet the target', () => {
    const sel = { nodes: [node('0-0-0-0', 8), node('1-0-0-0', 2), node('1-1-0-0', 2)], needHierarchy: [], totalPoints: 30 };
    expect(adaptivePointSize(sel, 2, 2, 8)).toBe(2);
  });
  it('grows with the leaf error and clamps at the maximum', () => {
    const sel = { nodes: [node('0-0-0-0', 12), node('1-0-0-0', 6)], needHierarchy: [], totalPoints: 20 };
    expect(adaptivePointSize(sel, 2, 2, 8)).toBe(6);
    expect(adaptivePointSize(sel, 2, 2, 5)).toBe(5);
  });
});
