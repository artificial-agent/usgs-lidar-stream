import { buildGeocodeUrl, MIN_REQUEST_INTERVAL_MS, parseGeocodeResults, type Place } from '../geocode/geocode';
import { el } from './dom';

export interface SearchElements {
  readonly form: HTMLFormElement;
  readonly input: HTMLInputElement;
  readonly results: HTMLElement;
}

/**
 * Place search. One Nominatim request per Enter or Go, at most one per second
 * (Nominatim usage policy); the first match moves the camera and the others
 * stay as buttons.
 */
export function bindSearch(e: SearchElements, goTo: (p: Place) => void): void {
  let abort: AbortController | null = null;
  let lastAt = -Infinity;

  async function search(query: string): Promise<void> {
    const url = buildGeocodeUrl(query);
    if (!url) return;
    abort?.abort();
    const ctrl = new AbortController();
    abort = ctrl;
    const wait = lastAt + MIN_REQUEST_INTERVAL_MS - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (ctrl.signal.aborted) return;
    lastAt = performance.now();
    e.results.textContent = 'Searching...';
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`place search: HTTP ${res.status}`);
      const places = parseGeocodeResults(await res.json());
      if (places.length === 0) {
        e.results.textContent = `No place in the United States matches "${query.trim()}".`;
        return;
      }
      goTo(places[0]!);
      // Offer the other matches (for example a county or a town of the same name in another state).
      const buttons = places.map((p, i) => {
        const b = el('button', '', `${i === 0 ? 'Showing: ' : ''}${p.label} (${p.kind})`);
        b.type = 'button';
        b.onclick = () => goTo(p);
        return b;
      });
      e.results.replaceChildren(...buttons, el('div', 'hint', 'Search by OpenStreetMap Nominatim'));
    } catch (err) {
      if (ctrl.signal.aborted) return;
      e.results.textContent = err instanceof Error ? err.message : String(err);
    }
  }

  e.form.onsubmit = (ev) => {
    ev.preventDefault();
    void search(e.input.value);
  };
}
