import type { Selection } from './select';

/**
 * Point size that matches the projected point spacing of the finest selected
 * level: the median screen-space error of leaf nodes (selected nodes with no
 * selected child), scaled so that a leaf at the target error gets `base`.
 * When the data runs out (zoomed past the deepest level) or the budget stops
 * refinement, leaf spacing grows and the points grow with it to close gaps.
 */
export function adaptivePointSize(sel: Selection, targetPx: number, base: number, max: number): number {
  const parentsOfSelected = new Set<string>();
  for (const n of sel.nodes) {
    const [d, x, y, z] = n.key.split('-').map(Number) as [number, number, number, number];
    if (d > 0) parentsOfSelected.add(`${n.projectId}/${d - 1}-${x >> 1}-${y >> 1}-${z >> 1}`);
  }
  const leafSse = sel.nodes
    .filter((n) => !parentsOfSelected.has(`${n.projectId}/${n.key}`) && Number.isFinite(n.sse))
    .map((n) => n.sse)
    .sort((a, b) => a - b);
  if (leafSse.length === 0) return base;
  const median = leafSse[Math.floor(leafSse.length / 2)]!;
  return Math.min(max, Math.max(base, (base * median) / targetPx));
}
