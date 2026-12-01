import { GeocodeCache } from '../geocode/cache';
import { buildGeocodeUrl, MIN_REQUEST_INTERVAL_MS, parseGeocodeResults, placeKindLabel, type Place } from '../geocode/geocode';
import { el } from './dom';

export interface SearchElements {
  readonly form: HTMLFormElement;
  readonly input: HTMLInputElement;
  readonly results: HTMLElement;
}

const placeText = (p: Place): string => `${p.label} (${placeKindLabel(p.kind)})`;

/** The answer to a search without text. */
const EMPTY_SEARCH_MESSAGE = 'Type a town, a state, or a ZIP code.';

export interface SearchControl {
  /** Removes the result or message and stops a running search: the camera moved by other means (Back, a jump). */
  clear(): void;
}

/**
 * Place search. One Nominatim request per Enter or Go, at most one per second
 * (Nominatim usage policy), and none for a query that was asked before (cache).
 * The first match moves the camera; the other matches stay in a folded list.
 * A new search, a change of the text or a new focus on the field clears the
 * old result, so no message stays after it is out of date. The caller clears
 * it when the camera moves by other means.
 */
export function bindSearch(e: SearchElements, goTo: (p: Place) => void, cache: GeocodeCache = new GeocodeCache()): SearchControl {
  let abort: AbortController | null = null;
  let lastAt = -Infinity;
  let busy = false;
  let places: Place[] = [];

  const message = (text: string, cls: 'msg' | 'hint'): void => {
    e.results.replaceChildren(el('p', cls, text));
  };
  const clear = (): void => {
    places = [];
    e.results.replaceChildren();
  };

  /** "Showing: <place>", a button that unfolds the other matches, and the attribution. */
  function showResults(current: number, expanded: boolean): void {
    const showing = el('p', 'showing', 'Showing: ');
    showing.append(el('b', '', places[current]!.label), ` (${placeKindLabel(places[current]!.kind)})`);
    const parts: HTMLElement[] = [showing];
    const others = places.map((p, i) => ({ p, i })).filter((x) => x.i !== current);
    if (others.length > 0) {
      const more = el('button', '', expanded ? 'Hide other matches' : `${others.length} other match${others.length === 1 ? '' : 'es'}`);
      more.type = 'button';
      more.id = 'search-more';
      more.setAttribute('aria-expanded', String(expanded));
      more.setAttribute('aria-controls', 'search-list');
      more.onclick = () => {
        showResults(current, !expanded);
        document.getElementById('search-more')?.focus();
      };
      const list = el('ul');
      list.id = 'search-list';
      list.hidden = !expanded;
      for (const { p, i } of others) {
        const b = el('button', '', placeText(p));
        b.type = 'button';
        b.onclick = () => {
          goTo(p);
          // Fold the list again, and keep the focus on the toggle that replaced the list.
          showResults(i, false);
          document.getElementById('search-more')?.focus();
        };
        const li = el('li');
        li.append(b);
        list.append(li);
      }
      parts.push(more, list);
    }
    parts.push(el('p', 'hint', 'Search by OpenStreetMap Nominatim'));
    e.results.replaceChildren(...parts);
  }

  async function search(query: string): Promise<void> {
    abort?.abort();
    const url = buildGeocodeUrl(query);
    if (!url) {
      places = [];
      message(EMPTY_SEARCH_MESSAGE, 'msg');
      return;
    }
    const ctrl = new AbortController();
    abort = ctrl;
    busy = true;
    try {
      let json = cache.get(url);
      if (json === undefined) {
        const wait = lastAt + MIN_REQUEST_INTERVAL_MS - performance.now();
        message('Searching…', 'hint');
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        if (ctrl.signal.aborted) return;
        lastAt = performance.now();
        const res = await fetch(url, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`The place search did not answer (HTTP ${res.status}). Try again later.`);
        json = await res.json();
        if (Array.isArray(json)) cache.set(url, json);
      }
      if (ctrl.signal.aborted) return;
      places = parseGeocodeResults(json);
      if (places.length === 0) {
        message(`No place in the United States matches "${query.trim()}".`, 'msg');
        return;
      }
      goTo(places[0]!);
      showResults(0, false);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      places = [];
      const offline = err instanceof TypeError;
      message(
        offline ? 'The place search is not available. Check the internet connection.' : err instanceof Error ? err.message : String(err),
        'msg',
      );
    } finally {
      if (abort === ctrl) busy = false;
    }
  }

  e.form.onsubmit = (ev) => {
    ev.preventDefault();
    void search(e.input.value);
  };
  // New text or a new visit to the field starts a new search: old results and messages go.
  e.input.addEventListener('input', () => {
    if (!busy) clear();
  });
  e.input.addEventListener('focus', () => {
    if (!busy && e.results.childElementCount > 0) clear();
  });
  return {
    clear: () => {
      abort?.abort();
      abort = null;
      busy = false;
      clear();
    },
  };
}
