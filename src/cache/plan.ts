/**
 * Cache and request planning. Pure: callers pass the current state in and
 * apply the returned plan.
 */

export interface CachedNode {
  readonly key: string;
  readonly points: number;
  /** Monotonic counter of the last update in which the node was selected. */
  readonly lastUsed: number;
}

/**
 * Keys to evict so that the resident point count fits `budget`.
 * Off-screen nodes (not in `desired`) go first, least recently used first.
 * Desired nodes go only when off-screen nodes are not enough, again LRU first.
 */
export function planEviction(entries: readonly CachedNode[], desired: ReadonlySet<string>, budget: number): string[] {
  let total = 0;
  for (const e of entries) total += e.points;
  if (total <= budget) return [];
  const order = [...entries].sort((a, b) => {
    const da = desired.has(a.key) ? 1 : 0;
    const db = desired.has(b.key) ? 1 : 0;
    return da - db || a.lastUsed - b.lastUsed || (a.key < b.key ? -1 : 1);
  });
  const out: string[] = [];
  for (const e of order) {
    if (total <= budget) break;
    out.push(e.key);
    total -= e.points;
  }
  return out;
}

export interface RequestPlan {
  readonly start: readonly string[];
  readonly cancel: readonly string[];
}

/**
 * Requests to cancel (in flight, no longer wanted) and to start
 * (wanted, not loaded, not in flight), in `desired` priority order,
 * without more than `maxConcurrent` requests in flight.
 */
export function planRequests(
  desired: readonly string[],
  loaded: ReadonlySet<string>,
  inFlight: ReadonlySet<string>,
  maxConcurrent: number,
): RequestPlan {
  const want = new Set(desired);
  const cancel = [...inFlight].filter((k) => !want.has(k));
  let slots = maxConcurrent - (inFlight.size - cancel.length);
  const start: string[] = [];
  for (const k of desired) {
    if (slots <= 0) break;
    if (loaded.has(k) || inFlight.has(k)) continue;
    start.push(k);
    slots--;
  }
  return { start, cancel };
}
