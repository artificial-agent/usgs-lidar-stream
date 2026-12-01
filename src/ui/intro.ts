import type { MapViewState } from '@deck.gl/core';
import { el } from './dom';

/** A place for the "Try:" buttons of the intro card. */
export interface IntroPlace {
  readonly name: string;
  /** Second line of the button: state or city. */
  readonly region: string;
  readonly view: MapViewState;
}

/**
 * Places that have LiDAR data and look good on the first visit. Each view is
 * above the streaming zoom, so points load at once.
 */
export const INTRO_PLACES: readonly IntroPlace[] = [
  { name: 'Downtown Denver', region: 'Colorado', view: { longitude: -104.9945, latitude: 39.7445, zoom: 15, pitch: 55, bearing: -20 } },
  { name: 'Manhattan', region: 'New York', view: { longitude: -74.0105, latitude: 40.7065, zoom: 15.3, pitch: 60, bearing: 30 } },
  {
    name: 'Golden Gate Bridge',
    region: 'San Francisco',
    view: { longitude: -122.4775, latitude: 37.8155, zoom: 15, pitch: 60, bearing: -25 },
  },
  { name: 'Grand Canyon', region: 'Arizona', view: { longitude: -112.05, latitude: 36.085, zoom: 13.2, pitch: 60, bearing: 0 } },
];

/** localStorage key: '1' after the user closed the intro card. */
export const INTRO_SEEN_KEY = 'lidar-explorer.intro-seen';

/**
 * True when the user closed the intro before. A storage that throws (private
 * mode, blocked site data) counts as "not seen", so the card shows again. Pure.
 */
export function introSeen(storage: () => Pick<Storage, 'getItem'>): boolean {
  try {
    return storage().getItem(INTRO_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

/** Remembers that the user closed the intro; does nothing when the storage throws. */
export function rememberIntroSeen(storage: () => Pick<Storage, 'setItem'>): void {
  try {
    storage().setItem(INTRO_SEEN_KEY, '1');
  } catch {
    // The card shows again on the next visit.
  }
}

/** How to move the map, for mouse and keyboard or for touch. Pure. */
export function introHelp(coarse: boolean): string {
  return coarse
    ? 'Drag to move. Pinch to zoom. Turn and tilt with two fingers. Tap the data to read it.'
    : 'Drag to move. Right-drag to turn and tilt. Scroll to zoom. With the keyboard, select the map, then use the arrow keys to move, + and − to zoom, and Shift with the arrow keys to turn and tilt.';
}

export interface IntroElements {
  readonly dialog: HTMLDialogElement;
  readonly places: HTMLElement;
  readonly help: HTMLElement;
  /** Buttons that close the card. */
  readonly close: readonly HTMLButtonElement[];
  /** The About button that opens the card again. */
  readonly open: HTMLButtonElement;
}

export interface IntroOptions {
  /** Moves the camera to a place. */
  readonly goTo: (vs: MapViewState) => void;
  readonly storage?: () => Pick<Storage, 'getItem' | 'setItem'>;
  readonly coarse?: () => boolean;
}

export interface Intro {
  show(): void;
  hide(): void;
}

/**
 * The intro card: a non-modal dialog. It shows on the first visit, and the
 * About button opens it again. Close and Esc do not move the camera; a "Try"
 * button moves it and closes the card. Focus moves into the card and back,
 * or to the About button when no element had the focus before.
 */
export function bindIntro(e: IntroElements, o: IntroOptions): Intro {
  const storage = o.storage ?? (() => window.localStorage);
  const coarse = o.coarse ?? (() => window.matchMedia('(pointer: coarse)').matches);
  let returnTo: HTMLElement | null = null;

  const hide = (): void => {
    if (!e.dialog.open) return;
    // The card is not modal: when the focus is outside it (Esc in the search box), the focus stays there.
    const active = document.activeElement;
    const moveFocus = !active || active === document.body || e.dialog.contains(active);
    e.dialog.close();
    rememberIntroSeen(storage);
    e.open.setAttribute('aria-expanded', 'false');
    // Back to the element that had the focus; on the first visit nothing had it, so the About button gets it (not the page).
    const target = returnTo && returnTo.isConnected ? returnTo : e.open;
    returnTo = null;
    if (moveFocus) target.focus({ preventScroll: true });
  };

  const show = (): void => {
    e.help.textContent = introHelp(coarse());
    if (!e.dialog.open) {
      const active = document.activeElement;
      returnTo = active instanceof HTMLElement && active !== document.body ? active : null;
      e.dialog.show();
    }
    e.open.setAttribute('aria-expanded', 'true');
    e.dialog.focus({ preventScroll: true });
  };

  e.places.replaceChildren(
    ...INTRO_PLACES.map((p) => {
      const b = el('button', 'btn');
      b.type = 'button';
      b.append(el('span', 'place-name', p.name), el('span', 'place-region', p.region));
      b.onclick = () => {
        o.goTo(p.view);
        hide();
      };
      return b;
    }),
  );
  for (const b of e.close) b.onclick = hide;
  e.open.onclick = () => (e.dialog.open ? hide() : show());
  // A non-modal dialog does not close on Esc by itself.
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && e.dialog.open && !ev.defaultPrevented) {
      ev.preventDefault();
      hide();
    }
  });

  if (!introSeen(storage)) show();
  return { show, hide };
}
