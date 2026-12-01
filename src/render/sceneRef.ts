import { groundElevationNear, zRangeNear, type PlacedPoints } from '../color/range';
import { TIMING, Z_QUANTILES } from '../config';
import { placed, type LoadedNode } from '../engine/engine';

export interface SceneRefChange {
  readonly zShift: boolean;
  readonly zRange: boolean;
}

/**
 * Two references that follow the view, throttled:
 * - zShift keeps the local ground near z = 0, where the flat basemap is;
 * - zRange is the elevation colour range of the points near the view centre.
 */
export class SceneReference {
  zShift = 0;
  zRange: [number, number] | null = null;
  private zShiftAt = -Infinity;
  private zRangeAt = -Infinity;

  /**
   * @param shown positions of the points on screen of a node (after the overlap and class filters)
   * @param centre view centre in EPSG:3857
   * @param radius EPSG:3857 metres around the centre for the colour range
   */
  update(
    nodes: readonly LoadedNode[],
    shown: ShownPositions,
    centre: readonly [number, number],
    zoom: number,
    radius: number,
    now: number,
  ): SceneRefChange {
    if (nodes.length === 0) {
      const had = this.zRange !== null;
      this.zRange = null;
      return { zShift: false, zRange: had };
    }
    const [cx, cy] = centre;
    let zShift = false;
    if (now - this.zShiftAt >= TIMING.zShiftIntervalMs) {
      this.zShiftAt = now;
      const near = nodes.filter((n) => n.depth <= 6 && cx >= n.bounds[0] && cx <= n.bounds[3] && cy >= n.bounds[1] && cy <= n.bounds[4]);
      const g = groundElevationNear(near.map(placed), cx, cy, Math.min(5000, Math.max(100, 40_000_000 / 2 ** zoom)));
      if (g !== null && Math.abs(-g - this.zShift) > 10) {
        this.zShift = -g;
        zShift = true;
      }
    }
    let zRange = false;
    if (now - this.zRangeAt >= TIMING.zRangeIntervalMs) {
      this.zRangeAt = now;
      // Points near the centre; when the centre has none (a hole, water), a wider area.
      const r = rangeAround(nodes, shown, cx, cy, radius) ?? rangeAround(nodes, shown, cx, cy, radius * 4);
      if (r && changedEnough(this.zRange, r)) {
        this.zRange = r;
        zRange = true;
      }
    }
    return { zShift, zRange };
  }
}

/** Positions of the shown points of a node, or null to use all its points. */
export type ShownPositions = (n: LoadedNode) => Float32Array | null;

/** Colour range from the shown points only: hidden noise (clouds, birds) must not stretch it. */
function rangeAround(nodes: readonly LoadedNode[], shown: ShownPositions, cx: number, cy: number, radius: number): [number, number] | null {
  const near: PlacedPoints[] = nodes
    .filter((n) => cx + radius >= n.bounds[0] && cx - radius <= n.bounds[3] && cy + radius >= n.bounds[1] && cy - radius <= n.bounds[4])
    .map((n) => ({ ...placed(n), positions: shown(n) ?? n.points.positions }));
  return zRangeNear(near, cx, cy, radius, Z_QUANTILES[0], Z_QUANTILES[1]);
}

/** True when a new range differs from the old one by more than 5 % of the old span (no flicker). */
export function changedEnough(old: readonly [number, number] | null, r: readonly [number, number]): boolean {
  if (!old) return true;
  const span = Math.max(1, old[1] - old[0]);
  return Math.abs(r[0] - old[0]) > span * 0.05 || Math.abs(r[1] - old[1]) > span * 0.05;
}
