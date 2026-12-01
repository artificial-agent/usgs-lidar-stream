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

interface Samples {
  /** z of all sampled points near the centre. */
  readonly all: Float32Array;
  /** z of the sampled ground-class (2) points near the centre. */
  readonly ground: Float32Array;
}

/**
 * z values of the points within `radius` EPSG:3857 metres of (x, y). Reads
 * every `stride`-th point, with the stride chosen so that at most about
 * `maxSamples` points are read; the buffers have a fixed size.
 */
function samplesNear(nodes: readonly PlacedPoints[], x: number, y: number, radius: number, maxSamples: number): Samples {
  let total = 0;
  for (const n of nodes) total += n.positions.length / 3;
  const stride = Math.max(1, Math.ceil(total / maxSamples));
  const cap = Math.ceil(total / stride) + nodes.length;
  const all = new Float32Array(cap);
  const ground = new Float32Array(cap);
  let na = 0;
  let ng = 0;
  for (const n of nodes) {
    const p = n.positions;
    // Local frame of this node: ground metres from its origin.
    const lx = (x - n.originX) * n.groundScale;
    const ly = (y - n.originY) * n.groundScale;
    const r = radius * n.groundScale;
    const r2 = r * r;
    for (let i = 0; i < p.length / 3; i += stride) {
      const dx = p[i * 3]! - lx;
      const dy = p[i * 3 + 1]! - ly;
      if (dx * dx + dy * dy > r2) continue;
      const z = p[i * 3 + 2]!;
      all[na++] = z;
      if (n.classification[i] === 2) ground[ng++] = z;
    }
  }
  return { all: all.subarray(0, na), ground: ground.subarray(0, ng) };
}

/**
 * Ground elevation near (x, y) in EPSG:3857: the median z of ground-class (2)
 * points within `radius` EPSG:3857 metres, or the 10 % z quantile of all points there
 * when no ground class exists. Null when no point is near.
 */
export function groundElevationNear(
  nodes: readonly PlacedPoints[],
  x: number,
  y: number,
  radius: number,
  maxSamples = 200_000,
): number | null {
  const s = samplesNear(nodes, x, y, radius, maxSamples);
  if (s.ground.length >= 10) return quantilesOf(s.ground, 0.5, 0.5)[0];
  if (s.all.length > 0) return quantilesOf(s.all, 0.1, 0.1)[0];
  return null;
}

/** Fewest ground-class samples for the low end of the range to come from the ground. */
const MIN_GROUND_SAMPLES = 100;
/** Quantile of all points for the "typical top" (see TAIL_LIMIT). */
const TYPICAL_TOP = 0.9;
/**
 * The top of the range is at most this many times the typical height span
 * (from the low end to the TYPICAL_TOP quantile). A few towers in a city then
 * saturate, and the ground and the ordinary buildings use more of the ramp;
 * a terrain or a forest, without such a long tail, is not affected.
 */
const TAIL_LIMIT = 1.5;

/**
 * Colour range of the points within `radius` of (x, y). The range follows
 * the area the user looks at, not the whole loaded data (a coarse node can
 * span a mountain range). Null when no point is near.
 *
 * - Low end: the `lo` quantile of the ground class when there is enough
 *   ground, else of all points (low noise and pits do not stretch it).
 * - High end: the `hi` quantile of all points, limited by TAIL_LIMIT.
 */
export function zRangeNear(
  nodes: readonly PlacedPoints[],
  x: number,
  y: number,
  radius: number,
  lo: number,
  hi: number,
  maxSamples = 200_000,
): [number, number] | null {
  const s = samplesNear(nodes, x, y, radius, maxSamples);
  if (s.all.length === 0) return null;
  const low = s.ground.length >= MIN_GROUND_SAMPLES ? quantilesOf(s.ground, lo, lo)[0] : null;
  const [allLo, allHi] = quantilesOf(s.all, lo, hi);
  // s.all is sorted now.
  const top = s.all[Math.round(Math.min(hi, TYPICAL_TOP) * (s.all.length - 1))]!;
  const zLo = low ?? allLo;
  const zHi = Math.max(zLo, Math.min(allHi, zLo + TAIL_LIMIT * Math.max(0, top - zLo)));
  // A flat area still needs a non-empty range.
  return zHi - zLo < 1 ? [zLo - 0.5, zLo + 0.5] : [zLo, zHi];
}
