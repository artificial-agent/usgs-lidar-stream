import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Deck, FlyToInterpolator, MapView, type Layer, type MapViewState, type PickingInfo } from '@deck.gl/core';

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
  /** `flying` is true for the frames of a flyTo animation and false otherwise (also on its last call). */
  onViewChange(cb: (vs: MapViewState, flying: boolean) => void): void;
  /** Moves the camera without user input, at once. */
  jumpTo(vs: MapViewState): void;
  /** Moves the camera without user input, as an animation of `durationMs`. */
  flyTo(vs: MapViewState, durationMs: number): void;
  /** True: the pointer is over an object that does something on a click (a pointer cursor). */
  setHoverClickable(clickable: boolean): void;
}

export interface ViewOptions {
  readonly mapContainer: HTMLElement;
  readonly deckCanvas: HTMLCanvasElement;
  readonly style: string;
  readonly initialViewState: MapViewState;
  /** Called with the object under the pointer (picking). */
  readonly onHover?: (info: PickingInfo, touch: boolean) => void;
  /** Called with the object under a click or a tap. */
  /** Called with the object under a click or a tap (null for none) and its canvas position. */
  readonly onClick?: (info: PickingInfo | null, x: number, y: number) => void;
  /** Called when the basemap style fails to load after all retries. */
  readonly onBasemapError?: (msg: string) => void;
}

// MapLibre 6 finds its worker next to its own module URL, and Vite's dependency
// pre-bundle moves that module. Give MapLibre the real file instead.
maplibregl.setWorkerUrl(maplibreWorkerUrl);

export const MAX_PITCH = 85;

/** Credit for the point data, next to the basemap credits. */
const DATA_ATTRIBUTION = '<a href="https://www.usgs.gov/3d-elevation-program" target="_blank" rel="noopener">LiDAR: USGS 3DEP</a>';

/** True when the browser can make a WebGL 2 context (deck.gl and MapLibre need one). */
export function supportsWebGL2(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/**
 * Folds the compact attribution to its (i) button. MapLibre folds it only on
 * a map drag, and this map gets no drag events (deck.gl takes the input).
 */
function collapseAttribution(container: HTMLElement): void {
  container.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show')?.classList.remove('maplibregl-compact-show');
}

/** True when two cameras differ by less than the URL precision. */
function sameView(a: MapViewState, b: MapViewState): boolean {
  return (
    Math.abs(a.longitude - b.longitude) < 1e-6 &&
    Math.abs(a.latitude - b.latitude) < 1e-6 &&
    Math.abs(a.zoom - b.zoom) < 1e-3 &&
    Math.abs((a.pitch ?? 0) - (b.pitch ?? 0)) < 0.1 &&
    Math.abs((a.bearing ?? 0) - (b.bearing ?? 0)) < 0.1
  );
}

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
    attributionControl: { compact: true, customAttribution: DATA_ATTRIBUTION },
  });
  collapseAttribution(opts.mapContainer);
  // The control can open again when the style adds its credits.
  map.once('load', () => collapseAttribution(opts.mapContainer));

  // The basemap is decoration: retry a failed style a few times, then report and go on.
  let styleRetries = 0;
  map.on('error', (e) => {
    if (map.isStyleLoaded()) return;
    const msg = e.error instanceof Error ? e.error.message : (JSON.stringify(e.error) ?? 'unknown error');
    if (styleRetries < 3) {
      styleRetries++;
      setTimeout(() => map.setStyle(opts.style), 1000 * styleRetries);
    } else {
      opts.onBasemapError?.(`basemap: ${msg}`);
    }
  });

  const listeners: ((vs: MapViewState, flying: boolean) => void)[] = [];
  let flying = false;
  let current: MapViewState = vs0;
  const sync = (vs: MapViewState): void => {
    current = vs;
    map.jumpTo({ center: [vs.longitude, vs.latitude], zoom: vs.zoom, bearing: vs.bearing ?? 0, pitch: vs.pitch ?? 0 });
    for (const cb of listeners) cb(vs, flying);
  };
  // deck.gl ignores an initialViewState that is deep-equal to the last one. A second
  // jump or flight to the same target (a repeated search) must still move the camera,
  // so each programmatic move carries a new sequence number.
  let seq = 0;
  // The running flight. A new flight interrupts the old one, and the old one's
  // interrupt event must not end the new one.
  let flightId = 0;
  const flightOver = (id: number): void => {
    if (id !== flightId || !flying) return;
    flying = false;
    for (const cb of listeners) cb(current, false);
  };
  let hoverClickable = false;
  const jumpTo = (vs: MapViewState): void => {
    flightId++;
    flying = false;
    deck.setProps({ initialViewState: { ...vs, maxPitch: MAX_PITCH, _seq: ++seq } as MapViewState });
    sync(vs);
  };
  const deck = new Deck<MapView>({
    canvas: opts.deckCanvas,
    views: new MapView({ repeat: false }),
    initialViewState: { ...vs0, maxPitch: MAX_PITCH },
    // Touch: pinch to zoom; two fingers turn (twist or drag sideways) and tilt (drag up or down).
    controller: { multiTouchDrag: 'rotate' },
    onViewStateChange: ({ viewState }) => {
      sync(viewState);
      return viewState;
    },
    ...(opts.onHover ? { onHover: (info, e) => opts.onHover!(info, e?.pointerType === 'touch') } : {}),
    getCursor: ({ isDragging }) => (isDragging ? 'grabbing' : hoverClickable ? 'pointer' : 'grab'),
    pickingRadius: 3,
    layers: [],
  });

  // Clicks and taps: the DOM click event and a pick at its position. (The deck.gl
  // onClick gesture did not fire in deck.gl 9.4 with this controller.) A drag
  // also ends in a click event: a press that moved is no click.
  const onClick = opts.onClick;
  if (onClick) {
    let down: [number, number] | null = null;
    opts.deckCanvas.addEventListener('pointerdown', (e) => {
      down = [e.clientX, e.clientY];
    });
    opts.deckCanvas.addEventListener('click', (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
      const r = opts.deckCanvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      onClick(deck.pickObject({ x, y, radius: 3 }), x, y);
    });
  }

  return {
    deck,
    map,
    setLayers: (layers) => deck.setProps({ layers }),
    onViewChange: (cb) => listeners.push(cb),
    jumpTo,
    flyTo: (vs, durationMs) => {
      // deck.gl starts no transition (and calls no end callback) when the camera is already
      // there, or before its first render: jump then.
      if (durationMs <= 0 || !deck.isInitialized || sameView(vs, current)) {
        jumpTo(vs);
        return;
      }
      const id = ++flightId;
      flying = true;
      deck.setProps({
        initialViewState: {
          ...vs,
          maxPitch: MAX_PITCH,
          _seq: ++seq,
          transitionDuration: durationMs,
          transitionInterpolator: new FlyToInterpolator(),
          onTransitionEnd: () => flightOver(id),
          onTransitionInterrupt: () => flightOver(id),
        } as MapViewState,
      });
    },
    setHoverClickable: (c) => {
      hoverClickable = c;
    },
  };
}
