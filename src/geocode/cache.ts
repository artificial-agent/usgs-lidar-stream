/**
 * Cache of place search answers, so that a repeated search does not call
 * Nominatim again. An in-memory map, backed by sessionStorage when the browser
 * allows it (every storage access can throw, for example in private mode).
 * It stores the raw JSON answer; the caller parses it again, so a changed or
 * damaged entry goes through the same validation as a fresh answer.
 */

const PREFIX = 'lidar-explorer.geocode:';

export class GeocodeCache {
  private readonly memory = new Map<string, unknown>();

  /**
   * @param storage sessionStorage, or a getter that throws when it is not available.
   * @param maxEntries most answers kept in memory; the oldest goes first.
   */
  constructor(
    private readonly storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => window.sessionStorage,
    private readonly maxEntries = 50,
  ) {}

  /** The cached answer for a request URL, or undefined. */
  get(url: string): unknown {
    if (this.memory.has(url)) return this.memory.get(url);
    let raw: string | null = null;
    try {
      raw = this.storage().getItem(PREFIX + url);
    } catch {
      return undefined;
    }
    if (raw === null) return undefined;
    try {
      const json: unknown = JSON.parse(raw);
      this.remember(url, json);
      return json;
    } catch {
      return undefined;
    }
  }

  set(url: string, json: unknown): void {
    this.remember(url, json);
    try {
      this.storage().setItem(PREFIX + url, JSON.stringify(json));
    } catch {
      // Storage full or blocked: the memory copy is enough for this page.
    }
  }

  private remember(url: string, json: unknown): void {
    this.memory.delete(url);
    this.memory.set(url, json);
    while (this.memory.size > this.maxEntries) {
      const oldest = this.memory.keys().next().value;
      if (oldest === undefined) break;
      this.memory.delete(oldest);
    }
  }
}
