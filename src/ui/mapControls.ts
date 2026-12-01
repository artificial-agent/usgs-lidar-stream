import type { MapViewState } from '@deck.gl/core';
import { metersPerPixel, scaleBar } from './scale';

export interface MapControlElements {
  readonly zoomIn: HTMLButtonElement;
  readonly zoomOut: HTMLButtonElement;
  readonly compass: HTMLButtonElement;
  readonly needle: HTMLElement;
  /** "2D": look straight down. */
  readonly flat: HTMLButtonElement;
  /** "3D": tilted view. */
  readonly tilted: HTMLButtonElement;
  readonly scaleBar: HTMLElement;
  readonly scaleLabel: HTMLElement;
}

/** Zoom range of the zoom buttons (deck.gl MapView limits). */
export const ZOOM_LIMITS = { min: 1, max: 20 } as const;
/** A pitch at or below this value counts as a top-down (2D) view. */
export const FLAT_PITCH = 5;
/** Pitch of the 3D button. */
export const TILT_PITCH = 55;

/** True when the view looks straight down. Pure. */
export function isFlat(vs: Pick<MapViewState, 'pitch'>): boolean {
  return (vs.pitch ?? 0) <= FLAT_PITCH;
}

/** Zoom after one zoom-button step, inside the limits. Pure. */
export function stepZoom(zoom: number, step: 1 | -1): number {
  return Math.max(ZOOM_LIMITS.min, Math.min(ZOOM_LIMITS.max, Math.round(zoom + step)));
}

/**
 * Zoom buttons, a compass (click: north up), a 2D / 3D switch (top-down or
 * tilted view) and a scale bar for the view centre.
 */
export function bindMapControls(
  e: MapControlElements,
  getView: () => MapViewState,
  jumpTo: (vs: MapViewState) => void,
): (vs: MapViewState) => void {
  e.zoomIn.onclick = () => {
    const vs = getView();
    jumpTo({ ...vs, zoom: stepZoom(vs.zoom, 1) });
  };
  e.zoomOut.onclick = () => {
    const vs = getView();
    jumpTo({ ...vs, zoom: stepZoom(vs.zoom, -1) });
  };
  e.compass.onclick = () => jumpTo({ ...getView(), bearing: 0 });
  e.flat.onclick = () => {
    const vs = getView();
    if (!isFlat(vs)) jumpTo({ ...vs, pitch: 0 });
  };
  e.tilted.onclick = () => {
    const vs = getView();
    if (isFlat(vs)) jumpTo({ ...vs, pitch: TILT_PITCH });
  };

  let last = '';
  return (vs) => {
    const bearing = vs.bearing ?? 0;
    const flat = isFlat(vs);
    const s = scaleBar(metersPerPixel(vs.latitude, vs.zoom), 100);
    const key = `${bearing.toFixed(1)}|${flat}|${vs.zoom.toFixed(3)}|${vs.latitude.toFixed(3)}`;
    if (key === last) return;
    last = key;
    e.needle.style.transform = `rotate(${-bearing}deg)`;
    const north = Math.abs((((bearing % 360) + 540) % 360) - 180) > 179.5;
    e.compass.title = north ? 'North is up' : 'Turn the map to north up';
    e.flat.setAttribute('aria-pressed', String(flat));
    e.tilted.setAttribute('aria-pressed', String(!flat));
    e.flat.title = flat ? 'Top-down view (on)' : 'Look straight down';
    e.tilted.title = flat ? 'Tilt the view' : 'Tilted 3D view (on)';
    e.zoomIn.disabled = vs.zoom >= ZOOM_LIMITS.max;
    e.zoomOut.disabled = vs.zoom <= ZOOM_LIMITS.min;
    e.scaleBar.style.width = `${s.px.toFixed(0)}px`;
    e.scaleLabel.textContent = flat ? s.label : `${s.label} (at center)`;
  };
}
