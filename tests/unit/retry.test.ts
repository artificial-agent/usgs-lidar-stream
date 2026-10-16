import { describe, expect, it } from 'vitest';
import { HttpError, isTransient, TransientError } from '../../src/net/http';
import { backoffMs, isBlocked, nextRetryAt, recordFailure } from '../../src/net/retry';

describe('retry policy', () => {
  it('doubles the backoff up to the maximum', () => {
    expect([1, 2, 3, 4, 7, 20].map((a) => backoffMs(a))).toEqual([1000, 2000, 4000, 8000, 60_000, 60_000]);
  });
  it('blocks a transient failure until its retry time and a permanent one always', () => {
    const t = recordFailure(undefined, 100, true, 'HTTP 503');
    expect(t).toMatchObject({ attempts: 1, retryAt: 1100, permanent: false });
    expect(isBlocked(t, 1099)).toBe(true);
    expect(isBlocked(t, 1100)).toBe(false);
    expect(recordFailure(t, 2000, true, 'x').retryAt).toBe(4000);
    const p = recordFailure(undefined, 0, false, 'HTTP 404');
    expect(isBlocked(p, 1e12)).toBe(true);
    expect(isBlocked(undefined, 0)).toBe(false);
  });
  it('finds the earliest future retry', () => {
    const rs = [recordFailure(undefined, 0, true, 'a'), recordFailure(undefined, 500, true, 'b'), recordFailure(undefined, 0, false, 'c')];
    expect(nextRetryAt(rs, 0)).toBe(1000);
    expect(nextRetryAt(rs, 1200)).toBe(1500);
    expect(nextRetryAt(rs, 2000)).toBeNull();
  });
  it('classifies errors', () => {
    expect(isTransient(new HttpError(503, 'u'))).toBe(true);
    expect(isTransient(new HttpError(429, 'u'))).toBe(true);
    expect(isTransient(new HttpError(404, 'u'))).toBe(false);
    expect(isTransient(new HttpError(403, 'u'))).toBe(false);
    expect(isTransient(new TypeError('Failed to fetch'))).toBe(true);
    expect(isTransient(new TransientError('timeout'))).toBe(true);
    expect(isTransient(new SyntaxError('bad JSON'))).toBe(false);
  });
});
