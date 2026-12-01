/**
 * Retry policy for remote resources. Pure: callers keep the records and pass
 * the time in.
 *
 * A transient failure (network error, HTTP 5xx, 408 or 429, a decode timeout
 * or a worker crash) is retried after an exponential backoff. A permanent
 * failure (other HTTP 4xx, invalid data) is not retried.
 */

export interface RetryPolicy {
  readonly baseMs: number;
  readonly maxMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = { baseMs: 1000, maxMs: 60_000 };

export interface FailureRecord {
  readonly attempts: number;
  /** Time (ms) after which a transient failure can be retried. */
  readonly retryAt: number;
  readonly permanent: boolean;
  readonly message: string;
}

/** Delay before the next attempt after `attempts` failures: base * 2^(attempts - 1), at most max. */
export function backoffMs(attempts: number, policy: RetryPolicy = DEFAULT_RETRY_POLICY): number {
  return Math.min(policy.maxMs, policy.baseMs * 2 ** Math.max(0, attempts - 1));
}

/** The record after one more failure. */
export function recordFailure(
  prev: FailureRecord | undefined,
  now: number,
  transient: boolean,
  message: string,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
): FailureRecord {
  const attempts = (prev?.attempts ?? 0) + 1;
  return { attempts, retryAt: transient ? now + backoffMs(attempts, policy) : Infinity, permanent: !transient, message };
}

/** True while a resource must not be requested. */
export function isBlocked(r: FailureRecord | undefined, now: number): boolean {
  return r !== undefined && (r.permanent || now < r.retryAt);
}

/** Earliest time after `now` at which one of the records can be retried, or null. */
export function nextRetryAt(records: Iterable<FailureRecord>, now: number): number | null {
  let t = Infinity;
  for (const r of records) if (!r.permanent && r.retryAt > now && r.retryAt < t) t = r.retryAt;
  return Number.isFinite(t) ? t : null;
}

/** True for an HTTP status that can succeed on a later attempt. */
export function isTransientStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}
