/** [lo, hi] quantiles of `z`. Sorts `z` in place: pass a scratch copy. */
function quantilesOf(z: Float32Array, lo: number, hi: number): [number, number] {
  const n = z.length;
  z.sort();
  const at = (q: number): number => z[Math.min(n - 1, Math.max(0, Math.round(q * (n - 1))))]!;
  return [at(lo), at(hi)];
}

export interface PlacedPoints {
  readonly positions: Float32Array;
  readonly classification: Uint8Array;
  /** EPSG:3857 origin of the positions and ground metres per EPSG:3857 metre. */
  readonly originX: number;
  readonly originY: number;
  readonly groundScale: number;
}

/**
 * [lo, hi] z quantiles over many nodes, sampled with a fixed stride so the
 * cost stays near `maxSamples` whatever the point count.
 */
export function sampledZRange(nodes: readonly PlacedPoints[], lo: number, hi: number, maxSamples: number): [number, number] | null {
  let total = 0;
  for (const n of nodes) total += n.positions.length / 3;
  if (total === 0) return null;
  const stride = Math.max(1, Math.floor(total / maxSamples));
  const z = new Float32Array(Math.ceil(total / stride) + nodes.length);
  let m = 0;
  for (const n of nodes) {
    const p = n.positions;
    for (let i = 0; i < p.length / 3; i += stride) z[m++] = p[i * 3 + 2]!;
  }
  return quantilesOf(z.subarray(0, m), lo, hi);
}

/**
 * Ground elevation near (x, y) in EPSG:3857: the median z of ground-class (2)
 * points within `radius` EPSG:3857 metres, or the 10 % z quantile of all points there
 * when no ground class exists. Null when no point is near.
 */
export function groundElevationNear(nodes: readonly PlacedPoints[], x: number, y: number, radius: number): number | null {
  const ground: number[] = [];
  const all: number[] = [];
  for (const n of nodes) {
    const p = n.positions;
    // Local frame of this node: ground metres from its origin.
    const lx = (x - n.originX) * n.groundScale;
    const ly = (y - n.originY) * n.groundScale;
    const r = radius * n.groundScale;
    const r2 = r * r;
    for (let i = 0; i < p.length / 3; i++) {
      const dx = p[i * 3]! - lx;
      const dy = p[i * 3 + 1]! - ly;
      if (dx * dx + dy * dy > r2) continue;
      const z = p[i * 3 + 2]!;
      all.push(z);
      if (n.classification[i] === 2) ground.push(z);
    }
  }
  if (ground.length >= 10) return quantilesOf(Float32Array.from(ground), 0.5, 0.5)[0];
  if (all.length > 0) return quantilesOf(Float32Array.from(all), 0.1, 0.1)[0];
  return null;
}
