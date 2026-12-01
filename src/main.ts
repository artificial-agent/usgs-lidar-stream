/**
 * Composition root: creates the view, the decode pool and the engine, and
 * connects them to the UI. The decisions live in pure modules; this file
 * holds the UI state and the render loop.
 */
import { WebMercatorViewport, type Layer, type MapViewState, type PickingInfo } from '@deck.gl/core';
import { decodeCatalog, parseCatalog, type Catalog, type ProjectEntry } from './catalog/catalog';
import { nearestSurvey } from './catalog/nearest';
import { buildElevationLut, buildMagmaLut, buildYearLut } from './color/colormap';
import { buildClassificationLut, classInfo, classKeepLut, classSchemeOf, isLegacyScheme, type ClassScheme } from './color/modes';
import { BASEMAP_STYLE, CATALOG_PATH, DEFAULT_VIEW, TIMING, workerCount } from './config';
import { DEFAULT_ENGINE_OPTIONS, StreamEngine, type LoadedNode } from './engine/engine';
import { placeZoom, usesCentre, type Place } from './geocode/geocode';
import { EARTH_RADIUS, lngLatToMercator, mercatorToLngLat } from './geo/mercator';
import { pointInPolygon } from './geo/polygon';
import { adaptivePointSize } from './lod/pointSize';
import { fetchJson, isTransient } from './net/http';
import { backoffMs } from './net/retry';
import { OverlayController } from './overlays/controller';
import { cameraFromViewport, viewBboxMercator } from './render/camera';
import { FootprintLayers, type FootprintFeature } from './render/footprints';
import { NodeRenderCache, type NodeStyle } from './render/nodeData';
import { NODE_LAYER_PREFIX, nodeLayer, type NodeRenderData } from './render/pointLayer';
import { SceneReference } from './render/sceneRef';
import { createMapDeckView, supportsWebGL2 } from './render/view';
import {
  bindControls,
  DEFAULT_SETTINGS,
  foldPanelOnPhone,
  setFileMessage,
  setOverlayState,
  setOverview,
  type Settings,
} from './ui/controls';
import { byId, el } from './ui/dom';
import { formatHud, statusAnnouncement, viewStatus, type StatusState } from './ui/hud';
import { bindIntro } from './ui/intro';
import {
  legendClasses,
  legendKey,
  renderCostLegend,
  renderLegend,
  type LegendClass,
  type LegendInput,
  type RgbCoverage,
} from './ui/legend';
import { bindMapControls } from './ui/mapControls';
import { NOTICE_ACTION_LABEL, viewNotice, type CatalogState, type Notice, type NoticeAction } from './ui/notice';
import {
  boxOfCorners,
  noLinesMessage,
  outsideAllSurveys,
  outsideMessage,
  overlayErrorMessage,
  READER_FAILED,
  type LngLatBox,
  type OverlayKind,
} from './ui/overlayMessages';
import { formatPointInfo, formatProjectInfo, tooltipPosition, type ReadoutLine } from './ui/readout';
import { bindSearch } from './ui/search';
import { formatHash, formatSearch, hasDebug, parseBudget, parseHash, parseUrlSettings, withBudget } from './ui/url';
import { DecodePool } from './worker/pool';

/** Stats for the HUD, the Playwright tests and scripts/perf.mjs. */
export interface AppStats {
  pointsLoaded: number;
  nodesRendered: number;
  inFlight: number;
  retryPending: number;
  settled: boolean;
  settledMs: number | null;
  firstPointsMs: number | null;
  fps: number;
  activeProjects: string[];
  errors: string[];
  zShift: number;
  zRange: [number, number] | null;
}

declare global {
  interface Window {
    /** Diagnostics; present in development and with `?debug`. */
    __lidar?: {
      stats: AppStats;
      jumpTo(vs: MapViewState): void;
      navigateTo(vs: MapViewState, o?: NavigateOptions): void;
      loadSampleOverlays(): Promise<void>;
    };
  }
}

const debug = hasDebug(location.search);
// The view settings of a shared link (?color=surface&shading=0...) apply before bindControls shows them.
const settings: Settings = {
  ...DEFAULT_SETTINGS,
  ...parseUrlSettings(location.search),
  budget: parseBudget(location.search) ?? DEFAULT_SETTINGS.budget,
};
const minZoom = DEFAULT_ENGINE_OPTIONS.minZoom;
/** Zoom of a "zoom in" or "go to a survey" jump: close enough for detail, wide enough for context. */
const EXPLORE_ZOOM = 12;
/** Length of a camera flight. */
const FLY_MS = 1200;

const dom = {
  deck: byId('deck', HTMLCanvasElement),
  statusLine: byId('status-line', HTMLDivElement),
  statusLive: byId('status-live', HTMLDivElement),
  progress: byId('progress', HTMLDivElement),
  hud: byId('hud', HTMLDivElement),
  readout: byId('readout', HTMLDivElement),
  panel: byId('panel', HTMLElement),
  notice: byId('notice', HTMLDivElement),
  noticeText: byId('notice-text', HTMLSpanElement),
  noticeAction: byId('notice-action', HTMLButtonElement),
  legend: byId('legend', HTMLDivElement),
  costLegend: byId('cost-legend', HTMLDivElement),
  overlayInfo: byId('overlay-info', HTMLDivElement),
  status: byId('status', HTMLDivElement),
};
dom.hud.hidden = !debug;

// Without WebGL 2 nothing can draw: say so on the whole page, and start nothing.
if (!supportsWebGL2()) {
  const box = el('div', 'fatal');
  box.setAttribute('role', 'alert');
  const link = el('a', '', 'About LiDAR Explorer on GitHub');
  link.href = 'https://github.com/artificial-agent/usgs-lidar-stream';
  link.rel = 'noopener';
  const more = el('p', 'more');
  more.append(link);
  box.append(
    el('p', 'app', 'LiDAR Explorer'),
    el('h2', '', 'The map cannot start'),
    el(
      'p',
      '',
      'This viewer needs WebGL 2, which is off or not supported in this browser. Turn on hardware acceleration or try another browser.',
    ),
    more,
  );
  document.body.append(box);
  dom.statusLine.hidden = true;
  // The page under the message: no keyboard focus and no screen reader on controls that do nothing.
  for (const id of ['panel', 'map-controls']) document.getElementById(id)?.setAttribute('inert', '');
  // Everything below needs WebGL 2. A top-level await that never settles stops this module without an error.
  await new Promise<never>(() => {});
}

/** Errors outside the engine (basemap, catalog); the engine keeps its own list. */
const appErrors: string[] = [];
const stats: AppStats = {
  pointsLoaded: 0,
  nodesRendered: 0,
  inFlight: 0,
  retryPending: 0,
  settled: false,
  settledMs: null,
  firstPointsMs: null,
  fps: 0,
  activeProjects: [],
  errors: [],
  zShift: 0,
  zRange: null,
};

let viewState: MapViewState = parseHash(location.hash) ?? DEFAULT_VIEW;
let catalogState: CatalogState = { status: 'loading' };
let catalog: Catalog = [];
let byName = new Map<string, ProjectEntry>();
let projectById = new Map<number, ProjectEntry>();
let footprints: FootprintLayers | null = null;
let engine: StreamEngine | null = null;
/** Rendered nodes of the last frame, by node key, for the point readout. */
let renderedByKey = new Map<string, LoadedNode>();

const scene = new SceneReference();
const overlays = new OverlayController();
const renderCache = new NodeRenderCache();
/** Point layers of the last frame; reused while their inputs stay the same. */
const layerCache = new Map<string, { layer: Layer; data: NodeRenderData; key: string }>();
/** The layer list that deck.gl has. */
let shownLayers: readonly Layer[] = [];
const elevationLut = buildElevationLut();
const yearLut = buildYearLut();
const classLuts: Readonly<Record<ClassScheme, Uint8Array>> = {
  'usgs-2012': buildClassificationLut('usgs-2012'),
  'usgs-2014': buildClassificationLut('usgs-2014'),
  asprs: buildClassificationLut('asprs'),
};
const costLut = buildMagmaLut();

const view = createMapDeckView({
  mapContainer: byId('map', HTMLDivElement),
  deckCanvas: dom.deck,
  style: BASEMAP_STYLE,
  initialViewState: viewState,
  onHover,
  onClick,
  onBasemapError: (m) => addError(m),
});

const pool = new DecodePool(
  workerCount(navigator.hardwareConcurrency),
  () => new Worker(new URL('./worker/decode.worker.ts', import.meta.url), { type: 'module' }),
);

function addError(m: string): void {
  appErrors.push(m);
  if (appErrors.length > 20) appErrors.shift();
  console.warn(m);
}

function viewport(): WebMercatorViewport {
  return new WebMercatorViewport({ ...viewState, width: dom.deck.clientWidth || 1, height: dom.deck.clientHeight || 1 });
}

/** Zoom of the last view the engine got; its stats describe that view. */
let engineZoom = -1;
function pushView(): void {
  if (!engine) return;
  const vp = viewport();
  engineZoom = viewState.zoom;
  engine.setView({ camera: cameraFromViewport(vp, scene.zShift), bbox: viewBboxMercator(vp), zoom: viewState.zoom });
}

const updateMapControls = bindMapControls(
  {
    zoomIn: byId('zoom-in', HTMLButtonElement),
    zoomOut: byId('zoom-out', HTMLButtonElement),
    compass: byId('compass', HTMLButtonElement),
    needle: byId('needle', HTMLSpanElement),
    flat: byId('view-2d', HTMLButtonElement),
    tilted: byId('view-3d', HTMLButtonElement),
    scaleBar: byId('scale-bar', HTMLDivElement),
    scaleLabel: byId('scale-label', HTMLDivElement),
  },
  () => viewState,
  (vs) => view.jumpTo(vs),
);

let viewTimer: ReturnType<typeof setTimeout> | null = null;
let hashTimer: ReturnType<typeof setTimeout> | null = null;
/** True during a camera flight. */
let flying = false;
view.onViewChange((vs, inFlight) => {
  viewState = vs;
  const landed = flying && !inFlight;
  flying = inFlight;
  // The data under the pointer is no longer where the readout says.
  showReadout(null);
  // Throttle (not debounce), so that streaming follows a long pan. A flight
  // streams only at its end, at once: the views on the way are gone in a moment.
  if (landed) pushView();
  else if (!flying) {
    viewTimer ??= setTimeout(() => {
      viewTimer = null;
      // A flight can start after a pan; it streams when it lands.
      if (!flying) pushView();
    }, TIMING.viewThrottleMs);
  }
  if (hashTimer) clearTimeout(hashTimer);
  hashTimer = setTimeout(writeHash, TIMING.hashDebounceMs);
  scheduleRender();
});

// --- Navigation and URL ------------------------------------------------------

function writeHash(): void {
  hashTimer = null;
  history.replaceState(null, '', `${location.search}${formatHash(viewState)}`);
}

export interface NavigateOptions {
  /** True: a new history entry, so that Back returns to the view before the jump. */
  readonly push?: boolean;
  /** True: a short flight (an instant jump when the user prefers reduced motion). */
  readonly animate?: boolean;
}

/**
 * Moves the camera on behalf of the user: search results, survey clicks,
 * notice buttons, the Back button. The one entry point for deliberate jumps.
 */
export function navigateTo(vs: MapViewState, o: NavigateOptions = {}): void {
  showReadout(null);
  if (o.push) {
    // The current entry keeps the view the user leaves. During a flight, the entry
    // already holds the target of that flight; a point on the way is no place to go back to.
    if (hashTimer) clearTimeout(hashTimer);
    hashTimer = null;
    if (!flying) writeHash();
    history.pushState(null, '', `${location.search}${formatHash(vs)}`);
  }
  if (o.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) view.flyTo(vs, FLY_MS);
  else view.jumpTo(vs);
}

// Back, Forward, or an edit of the hash in the address bar: go to the view in the URL.
// Both events can come for one navigation; the second one finds nothing to do.
let urlHandled = { hash: '', at: -Infinity };
function onUrlChange(): void {
  const vs = parseHash(location.hash);
  if (!vs || (location.hash === urlHandled.hash && performance.now() - urlHandled.at < 500)) return;
  urlHandled = { hash: location.hash, at: performance.now() };
  // "Showing: <place>" no longer describes the view.
  placeSearch.clear();
  navigateTo(vs, { animate: true });
}
window.addEventListener('popstate', onUrlChange);
window.addEventListener('hashchange', onUrlChange);

/** Keeps the view settings in the query string (replaceState: a setting is not a history step). */
let lastSettingsSearch = '';
function writeSettings(): void {
  const search = withBudget(formatSearch(location.search, settings, DEFAULT_SETTINGS), settings.budget, DEFAULT_SETTINGS.budget);
  if (search === lastSettingsSearch && search === location.search) return;
  lastSettingsSearch = search;
  if (search !== location.search) history.replaceState(null, '', `${location.pathname}${search}${location.hash}`);
}

/** A view of a survey: its whole footprint when that fits at a streaming zoom, else a close view at `at` (lng/lat). */
function surveyView(p: ProjectEntry, at: readonly [number, number]): MapViewState {
  const [w, s] = mercatorToLngLat(p.bbox[0], p.bbox[1]);
  const [e, n] = mercatorToLngLat(p.bbox[2], p.bbox[3]);
  const fit = new WebMercatorViewport({ width: dom.deck.clientWidth || 1, height: dom.deck.clientHeight || 1 }).fitBounds(
    [
      [w, s],
      [e, n],
    ],
    { padding: 40 },
  );
  if (fit.zoom >= minZoom) return { longitude: fit.longitude, latitude: fit.latitude, zoom: Math.min(16, fit.zoom), pitch: 0, bearing: 0 };
  return { longitude: at[0], latitude: at[1], zoom: EXPLORE_ZOOM, pitch: 45, bearing: 0 };
}

/** The view of the survey nearest to the view centre, a little inside its edge; null without surveys. */
function nearestSurveyView(): MapViewState | null {
  const [cx, cy] = lngLatToMercator(viewState.longitude, viewState.latitude);
  const near = nearestSurvey(catalog, cx, cy);
  if (!near) return null;
  // Go on past the nearest edge point by a quarter of the target view width, if that is still inside.
  const inset = 0.25 * (dom.deck.clientWidth || 1) * ((2 * Math.PI * EARTH_RADIUS) / (512 * 2 ** EXPLORE_ZOOM));
  const d = near.distance || 1;
  const ix = near.x + ((near.x - cx) / d) * inset;
  const iy = near.y + ((near.y - cy) / d) * inset;
  const inside = near.survey.polygons.some((poly) => pointInPolygon(poly, ix, iy));
  return surveyView(near.survey, mercatorToLngLat(inside ? ix : near.x, inside ? iy : near.y));
}

/**
 * A jump that the search did not make (a notice button, a survey outline, an
 * intro place): the search result no longer describes the view, and in the
 * phone layout the panel folds so that the map shows where the camera goes.
 */
function goToView(vs: MapViewState): void {
  placeSearch.clear();
  foldPanelOnPhone();
  navigateTo(vs, { push: true, animate: true });
}

function runNoticeAction(a: NoticeAction): void {
  switch (a) {
    case 'retry':
      void loadCatalog();
      return;
    case 'zoom-in':
      goToView({ ...viewState, zoom: Math.max(EXPLORE_ZOOM, viewState.zoom), pitch: 45 });
      return;
    case 'nearest': {
      const vs = nearestSurveyView();
      if (vs) goToView(vs);
    }
  }
}

let renderQueued = false;
function scheduleRender(): void {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function nodeStyle(): NodeStyle {
  return {
    mode: settings.colorMode,
    shading: settings.shading,
    keep: classKeepLut(settings.groundOnly, settings.hideNoise),
    keepLegacy: classKeepLut(settings.groundOnly, settings.hideNoise, true),
    hideWithheld: settings.hideNoise,
    keepKey: `${settings.groundOnly}${settings.hideNoise}`,
    classLuts,
    schemeOf,
    elevationLut,
  };
}

/** The class scheme of a survey, by its year (see classSchemeOf). */
function schemeOf(projectId: number): ClassScheme {
  return classSchemeOf(projectById.get(projectId)?.year ?? null);
}

/** EPSG:3857 metres per screen pixel at the current zoom (not ground metres: the colour range works in EPSG:3857). */
function mercatorPerPixel(): number {
  return (2 * Math.PI * EARTH_RADIUS) / (512 * 2 ** viewState.zoom);
}

function render(): void {
  const nodes = engine?.renderedNodes ?? [];
  const vp = viewport();
  const style = nodeStyle();
  const live = new Set<string>();
  renderedByKey = new Map();
  const renders = nodes.map((n) => {
    live.add(n.gkey);
    renderedByKey.set(n.gkey, n);
    return renderCache.get(n, engine?.coverageOf(n) ?? null, style);
  });
  renderCache.retain(live);

  const now = performance.now();
  const shown = (n: LoadedNode): Float32Array | null => renderCache.peek(n.gkey)?.data.attributes.getPosition.value ?? null;
  const change = scene.update(
    nodes,
    shown,
    lngLatToMercator(viewState.longitude, viewState.latitude),
    viewState.zoom,
    0.6 * Math.max(vp.width, vp.height) * mercatorPerPixel(),
    now,
  );
  if (change.zShift) setTimeout(pushView, 0);
  if (change.zRange) updateLegend();
  overlays.update(nodes, now);

  const sel = engine?.selection;
  const size =
    settings.adaptiveSize && sel
      ? adaptivePointSize(sel, settings.targetPx, settings.pointSize, settings.pointSize * 4)
      : settings.pointSize;
  const zRange = scene.zRange ?? [0, 1];
  const pointLayers = nodes.map((n, i) => {
    const r = renders[i]!;
    const key = `${size}|${scene.zShift}|${r.gpuElevation ? zRange.join() : ''}`;
    const hit = layerCache.get(n.gkey);
    if (hit && hit.data === r.data && hit.key === key) return hit.layer;
    const layer = nodeLayer({
      gkey: n.gkey,
      origin: n.originLngLat,
      data: r.data,
      pointSize: size,
      zShift: scene.zShift,
      elevation: { elevationRange: zRange, elevationColor: r.gpuElevation },
    });
    layerCache.set(n.gkey, { layer, data: r.data, key });
    return layer;
  });
  for (const k of layerCache.keys()) if (!live.has(k)) layerCache.delete(k);

  // Hidden outlines come back as new layers (see FootprintLayers.forget).
  if (!settings.footprints) footprints?.forget();
  const fp =
    footprints && settings.footprints
      ? footprints.layers({
          viewport: vp,
          viewBbox: viewBboxMercator(vp),
          active: new Set(engine?.stats.activeProjects ?? []),
          streaming: viewState.zoom >= minZoom,
        })
      : [];
  const layers = [...fp, ...pointLayers, ...overlays.layers(scene.zShift, settings.costmapOpacity)];
  // deck.gl draws the whole scene again for each new layer list; the same layers in a new list are no change.
  if (layers.length !== shownLayers.length || layers.some((l, i) => l !== shownLayers[i])) {
    shownLayers = layers;
    view.setLayers(layers);
  }
  updateMapControls(viewState);
  setOverview(viewState.zoom < minZoom);
  updateNotice();
  const s = engine?.stats;
  dom.progress.hidden = !(viewState.zoom >= minZoom && s && s.inFlight + s.hierarchyInFlight + s.projectsLoading > 0);
  writeSettings();
}

// --- Legend, notice, status -------------------------------------------------

/** The legend rows of the classes in the shown points (after the class filter), with the names of each survey's class scheme. */
function shownClasses(nodes: readonly LoadedNode[]): LegendClass[] {
  const style = nodeStyle();
  const flags = new Map<ClassScheme, Uint8Array>();
  for (const n of nodes) {
    const scheme = schemeOf(n.projectId);
    const keep = isLegacyScheme(scheme) ? style.keepLegacy : style.keep;
    const c = renderCache.classesOf(n);
    let f = flags.get(scheme);
    if (!f) flags.set(scheme, (f = new Uint8Array(256)));
    for (let k = 0; k < 256; k++) if (c[k] && keep[k]) f[k] = 1;
  }
  return legendClasses(flags);
}

/** How many shown surveys have photo colours; null while no point shows. */
function rgbCoverage(nodes: readonly LoadedNode[]): RgbCoverage | null {
  if (nodes.length === 0) return null;
  const withRgb = nodes.filter((n) => n.hasRgb).length;
  return withRgb === nodes.length ? 'all' : withRgb > 0 ? 'some' : 'none';
}

/**
 * "Photo color" is of no use where no survey in view has photo colours: the
 * option goes grey, and its text says why (a select list shows no tooltip of
 * an option). A selected option stays selected (the points then show height,
 * and the legend says so). In the overview the whole list is off.
 */
const rgbOption = document.querySelector<HTMLOptionElement>('#color-mode option[value="rgb"]');
/** The text and tooltip of the option before the first change, or null before that. */
let rgbLabel: { text: string; title: string } | null = null;
let lastRgb: RgbCoverage = 'all';
function updateRgbOption(overview: boolean, coverage: RgbCoverage | null): void {
  if (coverage) lastRgb = coverage;
  if (!rgbOption) return;
  rgbLabel ??= { text: rgbOption.textContent ?? '', title: rgbOption.title };
  const none = !overview && lastRgb === 'none';
  const text = none ? `${rgbLabel.text} (none here)` : rgbLabel.text;
  const title = none ? 'No survey in view has photo colors' : rgbLabel.title;
  if (rgbOption.disabled !== (overview || none)) rgbOption.disabled = overview || none;
  if (rgbOption.textContent !== text) rgbOption.textContent = text;
  if (rgbOption.title !== title) rgbOption.title = title;
}

let lastLegendKey = '';
function updateLegend(): void {
  const nodes = engine?.renderedNodes ?? [];
  const overview = viewState.zoom < minZoom;
  const coverage = rgbCoverage(nodes);
  updateRgbOption(overview, coverage);
  const input: LegendInput = {
    mode: settings.colorMode,
    overview,
    footprints: settings.footprints,
    zRange: scene.zRange,
    projects: (engine?.stats.activeProjects ?? []).map((n) => byName.get(n)).filter((p): p is ProjectEntry => p !== undefined),
    classes: settings.colorMode === 'classification' ? shownClasses(nodes) : null,
    rgb: coverage ?? lastRgb,
    elevationLut,
    yearLut,
  };
  const key = legendKey(input);
  if (key === lastLegendKey) return;
  lastLegendKey = key;
  renderLegend(dom.legend, input);
}

let notice: Notice | null = null;
let lastNotice = '';
function updateNotice(): void {
  // In a flight, or before the engine has seen the streaming zoom, its stats
  // describe another view: keep the last notice.
  if (catalogState.status === 'ready' && (flying || (viewState.zoom >= minZoom && engineZoom < minZoom))) return;
  const s = engine?.stats;
  notice = viewNotice({
    catalog: catalogState,
    zoom: viewState.zoom,
    minZoom,
    activeProjects: s?.activeProjects.length ?? 0,
    pointsRendered: s?.pointsRendered ?? 0,
    retryPending: s?.retryPending ?? 0,
    inFlight: s?.inFlight ?? 0,
    footprints: settings.footprints,
  });
  const n = notice;
  const key = n ? `${n.text}|${n.action}|${n.detail}` : '';
  if (key === lastNotice) return;
  lastNotice = key;
  dom.notice.hidden = n === null;
  dom.noticeText.textContent = n?.text ?? '';
  dom.notice.title = n?.detail ?? '';
  dom.noticeAction.hidden = !n?.action;
  dom.noticeAction.textContent = n?.action ? NOTICE_ACTION_LABEL[n.action] : '';
  updateStatus();
}
dom.noticeAction.onclick = () => {
  if (notice?.action) runNoticeAction(notice.action);
};

/** The status line; a state change also goes to the screen-reader live region. */
let lastStatusState: StatusState = 'hidden';
function updateStatus(): void {
  const s = engine?.stats;
  const nodes = engine?.renderedNodes ?? [];
  const st = viewStatus({
    pointsRendered: s?.pointsRendered ?? 0,
    surveys: new Set(nodes.map((n) => n.projectId)).size,
    loading: s ? s.inFlight + s.hierarchyInFlight + s.projectsLoading : 0,
    retryPending: s?.retryPending ?? 0,
    noticeShown: notice !== null || !engine,
  });
  dom.statusLine.hidden = st.text === '';
  dom.statusLine.textContent = st.text;
  if (st.state !== lastStatusState) {
    lastStatusState = st.state;
    const say = statusAnnouncement(st);
    if (say) dom.statusLive.textContent = say;
  }
}

function onEngineChange(): void {
  const s = engine!.stats;
  stats.pointsLoaded = s.pointsRendered;
  stats.nodesRendered = s.nodesRendered;
  stats.inFlight = s.inFlight;
  stats.retryPending = s.retryPending;
  stats.activeProjects = s.activeProjects;
  stats.firstPointsMs = s.firstPointsMs;
  stats.settled = s.settled && s.pointsRendered > 0;
  // Milliseconds since page navigation start.
  if (stats.settled && stats.settledMs === null) stats.settledMs = performance.now();
  scheduleRender();
}

// Status line, HUD and FPS, once a second.
let frames = 0;
let lastTick = performance.now();
function tick(now: number): void {
  frames++;
  if (now - lastTick >= TIMING.statusIntervalMs) {
    stats.fps = (frames * 1000) / (now - lastTick);
    frames = 0;
    lastTick = now;
    const s = engine?.stats;
    stats.zShift = scene.zShift;
    stats.zRange = scene.zRange;
    stats.errors = [...appErrors, ...(s?.errors ?? [])];
    updateStatus();
    if (debug) dom.hud.textContent = hudText();
    updateLegend();
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

function hudText(): string {
  const s = engine?.stats;
  const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  let pointBytes = 0;
  for (const n of engine?.renderedNodes ?? []) {
    const p = n.points;
    pointBytes +=
      p.positions.byteLength + p.intensity.byteLength + p.classification.byteLength + p.shade.byteLength + (p.rgb?.byteLength ?? 0);
  }
  return formatHud({
    pointsRendered: s?.pointsRendered ?? 0,
    pointsResident: s?.pointsResident ?? 0,
    pointBudget: settings.budget,
    nodesRendered: s?.nodesRendered ?? 0,
    nodesResident: s?.nodesResident ?? 0,
    inFlight: s?.inFlight ?? 0,
    hierarchyInFlight: s?.hierarchyInFlight ?? 0,
    retryPending: s?.retryPending ?? 0,
    bytesFetched: s?.bytesFetched ?? 0,
    pointsHidden: renderCache.hiddenPoints(),
    nodesSkipped: s?.nodesSkippedCovered ?? 0,
    bufferBytes: pointBytes + renderCache.colorBytes(),
    jsHeapBytes: mem ? mem.usedJSHeapSize : null,
    fps: stats.fps,
    firstPointsMs: s?.firstPointsMs ?? null,
    zoom: viewState.zoom,
    minZoom,
    activeProjects: s?.activeProjects ?? [],
    projectsLoading: s?.projectsLoading ?? 0,
    zShift: scene.zShift,
    errors: stats.errors,
  });
}

// --- Point readout ----------------------------------------------------------

/** Shows the readout as a tooltip next to the pointer at (x, y), canvas pixels; null hides it. It keeps clear of the panel. */
function showReadout(lines: readonly ReadoutLine[] | null, x = 0, y = 0): void {
  dom.readout.hidden = lines === null;
  if (!lines) return;
  dom.readout.replaceChildren(...lines.map((l) => el('div', l.kind ?? '', l.text)));
  const box = dom.deck.getBoundingClientRect();
  const panel = dom.panel.getBoundingClientRect();
  const avoid = panel.width > 0 ? panel : null;
  const [left, top] = tooltipPosition(
    box.left + x,
    box.top + y,
    dom.readout.offsetWidth,
    dom.readout.offsetHeight,
    window.innerWidth,
    window.innerHeight,
    avoid,
  );
  dom.readout.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}
// A lifted finger also "leaves": only a mouse or a pen that leaves the map hides the readout.
dom.deck.addEventListener('pointerleave', (e) => {
  if (e.pointerType !== 'touch') showReadout(null);
});

/** The readout of the point or the survey outline in a picking result, or null. */
function readoutOf(info: PickingInfo, hint: string | null): ReadoutLine[] | null {
  const id = info.layer?.id ?? '';
  if (id.startsWith(NODE_LAYER_PREFIX) && info.index >= 0) {
    const gkey = id.slice(NODE_LAYER_PREFIX.length);
    const n = renderedByKey.get(gkey);
    const r = renderCache.peek(gkey);
    if (!n || !r) return null;
    const i = r.sourceIndex ? r.sourceIndex[info.index]! : info.index;
    const p = n.points.positions;
    const [lng, lat] = mercatorToLngLat(n.originX + p[i * 3]! / n.groundScale, n.originY + p[i * 3 + 1]! / n.groundScale);
    const project = projectById.get(n.projectId);
    return formatPointInfo({
      lng,
      lat,
      z: p[i * 3 + 2]!,
      className: classInfo(n.points.classification[i]!, schemeOf(n.projectId)).name,
      survey: project?.name ?? String(n.projectId),
      year: project?.year ?? null,
    });
  }
  const f = info.object as Partial<FootprintFeature> | undefined;
  if (id === 'footprints' && f?.properties?.name)
    return formatProjectInfo(f.properties.name, f.properties.year ?? null, f.properties.count ?? 0, hint);
  return null;
}

function onHover(info: PickingInfo, touch: boolean): void {
  // A touch screen has no hover; a tap shows the readout (onClick).
  if (touch) return;
  const outline = info.layer?.id === 'footprints' && info.object !== undefined;
  view.setHoverClickable(outline);
  showReadout(readoutOf(info, 'Click to go there.'), info.x, info.y);
}

/**
 * A click or tap on a survey outline (overview) flies to that survey. A tap
 * on a point shows its readout: a touch screen has no hover.
 */
function onClick(info: PickingInfo | null, x: number, y: number): void {
  const f = info?.object as Partial<FootprintFeature> | undefined;
  const p = info?.layer?.id === 'footprints' && f?.properties?.name ? byName.get(f.properties.name) : undefined;
  if (p) {
    const at = info?.coordinate
      ? ([info.coordinate[0]!, info.coordinate[1]!] as const)
      : mercatorToLngLat((p.bbox[0] + p.bbox[2]) / 2, (p.bbox[1] + p.bbox[3]) / 2);
    goToView(surveyView(p, at));
    return;
  }
  showReadout(info ? readoutOf(info, null) : null, x, y);
}

// --- Overlays ---------------------------------------------------------------

/** The file readers (geotiff, proj4, togeojson) load on first use, so that they stay out of the main bundle. */
const overlayReaders = (): Promise<typeof import('./overlays/loaders')> => import('./overlays/loaders');
/** File name of the loaded GPS track, for the file button. */
let trajectoryFileName: string | null = null;

function status(msg: string): void {
  dom.status.textContent = msg;
}

function overlaysChanged(): void {
  dom.overlayInfo.textContent = overlays.info();
  const c = overlays.costmapInfo;
  renderCostLegend(dom.costLegend, c ? costLut : null, c?.range ?? null);
  setOverlayState({ trajectory: overlays.hasTrajectories ? trajectoryFileName : null, costmap: c?.name ?? null });
  status('');
  scheduleRender();
}

/** Shows the error under the file input and keeps the details in the console. */
function overlayError(kind: OverlayKind, text: string, e?: unknown): void {
  if (e !== undefined) console.warn(e);
  setFileMessage(kind, { text, level: 'error' });
}

/** Warns when no survey covers the overlay: then it has no 3D ground. Skipped until the survey index loads. */
function warnOutsideSurveys(kind: OverlayKind, name: string, box: LngLatBox | null): void {
  if (
    box &&
    catalog.length > 0 &&
    outsideAllSurveys(
      box,
      catalog.map((p) => p.bbox),
    )
  )
    setFileMessage(kind, { text: outsideMessage(kind, name), level: 'warn' });
}

/** Loads a GPS track; true when it loaded. With `fly`, the camera goes to it. */
async function setTrajectories(name: string, text: string, fly: boolean): Promise<boolean> {
  setFileMessage('trajectory', null);
  let readers: Awaited<ReturnType<typeof overlayReaders>>;
  try {
    readers = await overlayReaders();
  } catch (e) {
    overlayError('trajectory', READER_FAILED, e);
    return false;
  }
  let t: ReturnType<typeof readers.parseTrajectoryText>;
  try {
    t = readers.parseTrajectoryText(name, text);
  } catch (e) {
    overlayError('trajectory', overlayErrorMessage('trajectory', name, e), e);
    return false;
  }
  if (t.length === 0) {
    overlayError('trajectory', noLinesMessage(name));
    return false;
  }
  trajectoryFileName = name;
  overlays.setTrajectories(t, engine?.renderedNodes ?? [], performance.now());
  overlaysChanged();
  const b = overlays.trajectoryBounds();
  warnOutsideSurveys('trajectory', name, b);
  if (fly && b) {
    const vp = viewport().fitBounds(
      [
        [b[0], b[1]],
        [b[2], b[3]],
      ],
      { padding: 80 },
    );
    placeSearch.clear();
    navigateTo(
      { longitude: vp.longitude, latitude: vp.latitude, zoom: Math.min(17, vp.zoom), pitch: 50, bearing: 0 },
      { push: true, animate: true },
    );
  }
  return true;
}

/** Loads a cost map; true when it loaded. */
async function setCostmap(name: string, buf: ArrayBuffer): Promise<boolean> {
  setFileMessage('costmap', null);
  let readers: Awaited<ReturnType<typeof overlayReaders>>;
  try {
    readers = await overlayReaders();
  } catch (e) {
    overlayError('costmap', READER_FAILED, e);
    return false;
  }
  try {
    const c = await readers.loadCostmap(name, buf);
    overlays.setCostmap(c, engine?.renderedNodes ?? [], performance.now());
    overlaysChanged();
    warnOutsideSurveys('costmap', name, boxOfCorners(c.corners));
    return true;
  } catch (e) {
    overlayError('costmap', overlayErrorMessage('costmap', name, e), e);
    return false;
  }
}

async function loadSampleOverlays(): Promise<void> {
  const base = import.meta.env.BASE_URL;
  try {
    const [traj, tif] = await Promise.all([fetch(`${base}samples/trajectory.geojson`), fetch(`${base}samples/costmap.tif`)]);
    if (!traj.ok || !tif.ok) throw new Error(`HTTP ${traj.ok ? tif.status : traj.status}`);
    const costmap = await setCostmap('costmap.tif', await tif.arrayBuffer());
    const track = await setTrajectories('trajectory.geojson', await traj.text(), true);
    // On a phone the open panel would hide the example: it folds. After an error it stays open, with the message.
    if (costmap && track) foldPanelOnPhone();
  } catch (e) {
    console.warn(e);
    status('Could not load the example. Check the internet connection and try again.');
  }
}

// --- Search and controls ----------------------------------------------------

/** Moves the camera to a place: a fit to its bbox, or a fixed zoom at its centre. */
function goToPlace(p: Place): void {
  let longitude = p.lng;
  let latitude = p.lat;
  let fit = NaN;
  if (!usesCentre(p)) {
    const vp = viewport().fitBounds(
      [
        [p.bbox[0], p.bbox[1]],
        [p.bbox[2], p.bbox[3]],
      ],
      { padding: 40 },
    );
    longitude = vp.longitude;
    latitude = vp.latitude;
    fit = vp.zoom;
  }
  const zoom = placeZoom(p, fit);
  // Tilt only where points stream; a state-wide view shows the footprints from above.
  navigateTo({ longitude, latitude, zoom, pitch: zoom >= minZoom ? 45 : 0, bearing: 0 }, { push: true, animate: true });
  // On a phone the open panel would hide the place.
  foldPanelOnPhone();
}

const placeSearch = bindSearch(
  { form: byId('search', HTMLFormElement), input: byId('search-input', HTMLInputElement), results: byId('search-results', HTMLDivElement) },
  goToPlace,
);
bindControls(settings, {
  changed: () => {
    updateLegend();
    scheduleRender();
  },
  engine: (o) => {
    engine?.setOptions(o);
    writeSettings();
  },
  trajectoryFile: async (f) => {
    await setTrajectories(f.name, await f.text(), true);
  },
  costmapFile: async (f) => {
    await setCostmap(f.name, await f.arrayBuffer());
  },
  sampleOverlays: loadSampleOverlays,
  clearOverlays: () => {
    overlays.clear();
    trajectoryFileName = null;
    setFileMessage('trajectory', null);
    setFileMessage('costmap', null);
    overlaysChanged();
  },
});
// The "Try" buttons of the intro card move the camera; Close and Esc do not.
bindIntro(
  {
    dialog: byId('intro', HTMLDialogElement),
    places: byId('intro-places', HTMLDivElement),
    help: byId('intro-help', HTMLParagraphElement),
    close: [byId('intro-close', HTMLButtonElement), byId('intro-start', HTMLButtonElement)],
    open: byId('about-open', HTMLButtonElement),
  },
  { goTo: goToView },
);

if (import.meta.env.DEV || debug) window.__lidar = { stats, jumpTo: (vs) => view.jumpTo(vs), navigateTo, loadSampleOverlays };
// --- Start ------------------------------------------------------------------

let catalogAttempts = 0;
let catalogTimer: ReturnType<typeof setTimeout> | null = null;

/** Loads the project index; a transient failure retries with backoff, and the notice offers a Retry button. */
async function loadCatalog(): Promise<void> {
  if (catalogTimer) clearTimeout(catalogTimer);
  catalogTimer = null;
  catalogState = { status: 'loading' };
  updateNotice();
  try {
    const json = decodeCatalog(await fetchJson(`${import.meta.env.BASE_URL}${CATALOG_PATH}`));
    catalog = parseCatalog(json);
    byName = new Map(catalog.map((p) => [p.name, p]));
    projectById = new Map(catalog.map((p) => [p.id, p]));
    // Keep the WGS84 geometry for display; add the parsed year for colour and labels.
    const display = json.features.flatMap((f) => {
      const p = byName.get(f.properties.name);
      return p ? [{ ...f, properties: { ...f.properties, year: p.year } }] : [];
    });
    footprints = new FootprintLayers(catalog, display, yearLut);
    catalogState = { status: 'ready' };
    engine = new StreamEngine(
      catalog,
      { fetchJson, decoder: pool, now: () => performance.now() },
      { ...DEFAULT_ENGINE_OPTIONS, pointBudget: settings.budget, targetPx: settings.targetPx },
      onEngineChange,
    );
    pushView();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    catalogState = { status: 'failed', message: msg };
    addError(`project index: ${msg}`);
    if (isTransient(e)) catalogTimer = setTimeout(() => void loadCatalog(), backoffMs(++catalogAttempts));
  }
  updateLegend();
  scheduleRender();
}

void loadCatalog();
