import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Deck, MapView, type Layer, type MapViewState, type PickingInfo } from '@deck.gl/core';

/**
 * deck.gl owns the camera and draws the points; MapLibre is a non-interactive
 * basemap that follows the deck.gl view state through its public jumpTo API.
 *
 * Reason: @deck.gl/mapbox 9.4 (MapboxOverlay) reads private MapLibre fields
 * (map.transform, map.painter, map.style._order) that MapLibre 6 no longer has,
 * and MapLibre 5.x carries advisory GHSA-jrc7-96c5-q579. This layout uses only
 * public APIs of both libraries.
 */
export interface MapDeckView {
  readonly deck: Deck<MapView>;
  readonly map: maplibregl.Map;
  setLayers(layers: Layer[]): void;
  onViewChange(cb: (vs: MapViewState) => void): void;
  /** Moves the camera without user input. */
  jumpTo(vs: MapViewState): void;
}

export interface ViewOptions {
  readonly mapContainer: HTMLElement;
  readonly deckCanvas: HTMLCanvasElement;
  readonly style: string;
  readonly initialViewState: MapViewState;
  /** Called with the object under the pointer (picking). */
  readonly onHover?: (info: PickingInfo) => void;
  /** Called when the basemap style fails to load after all retries. */
  readonly onBasemapError?: (msg: string) => void;
}

// MapLibre 6 finds its worker next to its own module URL, and Vite's dependency
// pre-bundle moves that module. Give MapLibre the real file instead.
maplibregl.setWorkerUrl(maplibreWorkerUrl);

export const MAX_PITCH = 85;

export function createMapDeckView(opts: ViewOptions): MapDeckView {
  const vs0 = opts.initialViewState;
  const map = new maplibregl.Map({
    container: opts.mapContainer,
    style: opts.style,
    interactive: false,
    center: [vs0.longitude, vs0.latitude],
    zoom: vs0.zoom,
    bearing: vs0.bearing ?? 0,
    pitch: vs0.pitch ?? 0,
    maxPitch: MAX_PITCH,
    attributionControl: { compact: true },
  });

  // The basemap is decoration: retry a failed style a few times, then report and go on.
  let styleRetries = 0;
  map.on('error', (e) => {
    if (map.isStyleLoaded()) return;
    const msg = e.error instanceof Error ? e.error.message : String(e.error);
    if (styleRetries < 3) {
      styleRetries++;
      setTimeout(() => map.setStyle(opts.style), 1000 * styleRetries);
    } else {
      opts.onBasemapError?.(`basemap: ${msg}`);
    }
  });

  const listeners: ((vs: MapViewState) => void)[] = [];
  const sync = (vs: MapViewState): void => {
    map.jumpTo({ center: [vs.longitude, vs.latitude], zoom: vs.zoom, bearing: vs.bearing ?? 0, pitch: vs.pitch ?? 0 });
    for (const cb of listeners) cb(vs);
  };
  const deck = new Deck<MapView>({
    canvas: opts.deckCanvas,
    views: new MapView({ repeat: false }),
    initialViewState: { ...vs0, maxPitch: MAX_PITCH },
    controller: true,
    onViewStateChange: ({ viewState }) => {
      sync(viewState);
      return viewState;
    },
    ...(opts.onHover ? { onHover: opts.onHover } : {}),
    pickingRadius: 3,
    layers: [],
  });

  return {
    deck,
    map,
    setLayers: (layers) => deck.setProps({ layers }),
    onViewChange: (cb) => listeners.push(cb),
    jumpTo: (vs) => {
      deck.setProps({ initialViewState: { ...vs, maxPitch: MAX_PITCH } });
      sync(vs);
    },
  };
}
