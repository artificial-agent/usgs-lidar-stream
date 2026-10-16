import { isTransientStatus } from './retry';

/** An HTTP response with an error status. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(`HTTP ${status} for ${url}`);
    this.name = 'HttpError';
  }
}

/** A failure that can succeed on a later attempt (as opposed to bad data or a missing file). */
export class TransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TransientError';
  }
}

/**
 * True when a later attempt can succeed. `fetch` rejects with a TypeError for a
 * network failure (and for a CORS rejection, which a retry does not fix, but the
 * two look the same to the page).
 */
export function isTransient(e: unknown): boolean {
  if (e instanceof HttpError) return isTransientStatus(e.status);
  if (e instanceof TransientError) return true;
  return e instanceof TypeError;
}

export type FetchJson = (url: string) => Promise<unknown>;

/** GET and parse JSON. Plain GET only: a custom header triggers a CORS preflight that S3 rejects. */
export const fetchJson: FetchJson = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new HttpError(res.status, url);
  return res.json();
};
