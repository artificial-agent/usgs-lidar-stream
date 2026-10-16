import type { MapViewState } from '@deck.gl/core';
import { metersPerPixel, scaleBar } from './scale';

export interface MapControlElements {
  readonly compass: HTMLButtonElement;
  readonly needle: HTMLElement;
  readonly tilt: HTMLButtonElement;
  readonly scaleBar: HTMLElement;
  readonly scaleLabel: HTMLElement;
}

/**
 * Compass (click: north up), a 2D / 3D button (top-down or tilted view) and
 * a scale bar for the view centre.
 */
export function bindMapControls(e: MapControlElements, getView: () => MapViewState, jumpTo: (vs: MapViewState) => void): (vs: MapViewState) => void {
  e.compass.onclick = () => jumpTo({ ...getView(), bearing: 0 });
  e.tilt.onclick = () => {
    const vs = getView();
    jumpTo({ ...vs, pitch: (vs.pitch ?? 0) > 5 ? 0 : 55 });
  };
  return (vs) => {
    e.needle.style.transform = `rotate(${-(vs.bearing ?? 0)}deg)`;
    const flat = (vs.pitch ?? 0) <= 5;
    e.tilt.textContent = flat ? '3D' : '2D';
    e.tilt.title = flat ? 'Tilt the view' : 'Look straight down';
    const s = scaleBar(metersPerPixel(vs.latitude, vs.zoom), 100);
    e.scaleBar.style.width = `${s.px.toFixed(0)}px`;
    e.scaleLabel.textContent = (vs.pitch ?? 0) > 5 ? `${s.label} (at centre)` : s.label;
  };
}
