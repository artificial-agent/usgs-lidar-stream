/**
 * Composition root: creates the view, the decode pool and the engine, and
 * connects them to the UI. The decisions live in pure modules; this file
 * holds the UI state and the render loop.
 */
import { WebMercatorViewport, type Layer, type MapViewState, type PickingInfo } from '@deck.gl/core';
import { parseCatalog, type Catalog, type ProjectEntry } from './catalog/catalog';
import { buildMagmaLut, buildViridisLut } from './color/colormap';
import { ASPRS_CLASSES, buildClassificationLut, classKeepLut } from './color/modes';
import { BASEMAP_STYLE, CATALOG_PATH, DEFAULT_VIEW, TIMING, workerCount } from './config';
import { DEFAULT_ENGINE_OPTIONS, StreamEngine, type LoadedNode } from './engine/engine';
import { placeZoom, usesCentre, type Place } from './geocode/geocode';
import { EARTH_RADIUS, lngLatToMercator, mercatorToLngLat } from './geo/mercator';
import { adaptivePointSize } from './lod/pointSize';
import { fetchJson, isTransient } from './net/http';
import { backoffMs } from './net/retry';
import { OverlayController } from './overlays/controller';
import { cameraFromViewport, viewBboxMercator } from './render/camera';
import { FootprintLayers, type FootprintFeature } from './render/footprints';
import { NodeRenderCache, type NodeStyle } from './render/nodeData';
import { NODE_LAYER_PREFIX, nodeLayer, type NodeRenderData } from './render/pointLayer';
import { SceneReference } from './render/sceneRef';
import { createMapDeckView } from './render/view';
import { bindControls, DEFAULT_SETTINGS, setFileMessage, setOverlayState, setOverview, type Settings } from './ui/controls';
import { byId, el } from './ui/dom';
import { formatHud, formatStatus } from './ui/hud';
import { bindIntro } from './ui/intro';
import { legendKey, renderCostLegend, renderLegend, type LegendInput } from './ui/legend';
import { bindMapControls } from './ui/mapControls';
import { viewNotice, type CatalogState } from './ui/notice';
import { boxOfCorners, noLinesMessage, outsideAllSurveys, outsideMessage, overlayErrorMessage, READER_FAILED, type LngLatBox, type OverlayKind } from './ui/overlayMessages';
import { formatPointInfo, formatProjectInfo } from './ui/readout';
import { bindSearch } from './ui/search';
import { formatHash, hasDebug, parseBudget, parseHash } from './ui/url';
import { isRecord } from './util/guards';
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
    __lidar?: { stats: AppStats; jumpTo(vs: MapViewState): void; loadSampleOverlays(): Promise<void> };
  }
}

const debug = hasDebug(location.search);
const settings: Settings = { ...DEFAULT_SETTINGS, budget: parseBudget(location.search) ?? DEFAULT_SETTINGS.budget };
const minZoom = DEFAULT_ENGINE_OPTIONS.minZoom;

const dom = {
  deck: byId('deck', HTMLCanvasElement),
  statusLine: byId('status-line', HTMLDivElement),
  hud: byId('hud', HTMLDivElement),
  readout: byId('readout', HTMLDivElement),
  notice: byId('notice', HTMLDivElement),
  noticeText: byId('notice-text', HTMLSpanElement),
  noticeRetry: byId('notice-retry', HTMLButtonElement),
  legend: byId('legend', HTMLDivElement),
  costLegend: byId('cost-legend', HTMLDivElement),
  overlayInfo: byId('overlay-info', HTMLDivElement),
  status: byId('status', HTMLDivElement),
};
dom.hud.hidden = !debug;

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
const elevationLut = buildViridisLut();
const classLut = buildClassificationLut();
const costLut = buildMagmaLut();

const view = createMapDeckView({
  mapContainer: byId('map', HTMLDivElement),
  deckCanvas: dom.deck,
  style: BASEMAP_STYLE,
  initialViewState: viewState,
  onHover,
  onBasemapError: (m) => addError(m),
});

const pool = new DecodePool(workerCount(navigator.hardwareConcurrency), () => new Worker(new URL('./worker/decode.worker.ts', import.meta.url), { type: 'module' }));

function addError(m: string): void {
  appErrors.push(m);
  if (appErrors.length > 20) appErrors.shift();
  console.warn(m);
}

function viewport(): WebMercatorViewport {
  return new WebMercatorViewport({ ...viewState, width: dom.deck.clientWidth || 1, height: dom.deck.clientHeight || 1 });
}

function pushView(): void {
  if (!engine) return;
  const vp = viewport();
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
view.onViewChange((vs) => {
  viewState = vs;
  // Throttle (not debounce), so that streaming follows a long pan.
  viewTimer ??= setTimeout(() => {
    viewTimer = null;
    pushView();
  }, TIMING.viewThrottleMs);
  if (hashTimer) clearTimeout(hashTimer);
  hashTimer = setTimeout(() => history.replaceState(null, '', `${location.search}${formatHash(viewState)}`), TIMING.hashDebounceMs);
  scheduleRender();
});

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
    classLut,
    elevationLut,
  };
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
  const change = scene.update(nodes, shown, lngLatToMercator(viewState.longitude, viewState.latitude), viewState.zoom, 0.6 * Math.max(vp.width, vp.height) * mercatorPerPixel(), now);
  if (change.zShift) setTimeout(pushView, 0);
  if (change.zRange) updateLegend();
  overlays.update(nodes, now);

  const sel = engine?.selection;
  const size = settings.adaptiveSize && sel ? adaptivePointSize(sel, settings.targetPx, settings.pointSize, settings.pointSize * 4) : settings.pointSize;
  const zRange = scene.zRange ?? [0, 1];
  const pointLayers = nodes.map((n, i) => {
    const r = renders[i]!;
    const key = `${size}|${scene.zShift}|${r.gpuElevation ? zRange.join() : ''}`;
    const hit = layerCache.get(n.gkey);
    if (hit && hit.data === r.data && hit.key === key) return hit.layer;
    const layer = nodeLayer({ gkey: n.gkey, origin: n.originLngLat, data: r.data, pointSize: size, zShift: scene.zShift, elevation: { elevationRange: zRange, elevationColor: r.gpuElevation } });
    layerCache.set(n.gkey, { layer, data: r.data, key });
    return layer;
  });
  for (const k of layerCache.keys()) if (!live.has(k)) layerCache.delete(k);

  const fp =
    footprints && settings.footprints
      ? footprints.layers({ viewport: vp, viewBbox: viewBboxMercator(vp), active: new Set(engine?.stats.activeProjects ?? []), streaming: viewState.zoom >= minZoom })
      : [];
  view.setLayers([...fp, ...pointLayers, ...overlays.layers(scene.zShift, settings.costmapOpacity)]);
  updateMapControls(viewState);
  setOverview(viewState.zoom < minZoom);
  updateNotice();
}

// --- Legend, notice, status -------------------------------------------------

let lastLegendKey = '';
function updateLegend(): void {
  const nodes = engine?.renderedNodes ?? [];
  let classes: Uint8Array | null = null;
  if (settings.colorMode === 'classification') {
    const style = nodeStyle();
    classes = new Uint8Array(256);
    for (const n of nodes) {
      const keep = n.points.legacyClasses ? style.keepLegacy : style.keep;
      const c = renderCache.classesOf(n);
      for (let k = 0; k < 256; k++) if (c[k] && keep[k]) classes[k] = 1;
    }
  }
  const input: LegendInput = {
    mode: settings.colorMode,
    overview: viewState.zoom < minZoom,
    footprints: settings.footprints,
    zRange: scene.zRange,
    projects: (engine?.stats.activeProjects ?? []).map((n) => byName.get(n)).filter((p): p is ProjectEntry => p !== undefined),
    classes,
    elevationLut,
  };
  const key = legendKey(input);
  if (key === lastLegendKey) return;
  lastLegendKey = key;
  renderLegend(dom.legend, input);
}

let lastNotice = '';
function updateNotice(): void {
  const s = engine?.stats;
  const n = viewNotice({
    catalog: catalogState,
    zoom: viewState.zoom,
    minZoom,
    activeProjects: s?.activeProjects.length ?? 0,
    pointsRendered: s?.pointsRendered ?? 0,
    retryPending: s?.retryPending ?? 0,
    inFlight: s?.inFlight ?? 0,
  });
  const key = n ? `${n.text}|${n.retry}` : '';
  if (key === lastNotice) return;
  lastNotice = key;
  dom.notice.hidden = n === null;
  dom.noticeText.textContent = n?.text ?? '';
  dom.noticeRetry.hidden = !n?.retry;
}
dom.noticeRetry.onclick = () => void loadCatalog();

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
    dom.statusLine.textContent = formatStatus({
      pointsRendered: s?.pointsRendered ?? 0,
      projects: s?.activeProjects.length ?? 0,
      inFlight: (s?.inFlight ?? 0) + (s?.hierarchyInFlight ?? 0),
      retryPending: s?.retryPending ?? 0,
      streaming: viewState.zoom >= minZoom && catalogState.status === 'ready',
    });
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
    pointBytes += p.positions.byteLength + p.intensity.byteLength + p.classification.byteLength + p.shade.byteLength + (p.rgb?.byteLength ?? 0);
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

function showReadout(lines: readonly string[] | null): void {
  dom.readout.hidden = lines === null;
  if (lines) dom.readout.replaceChildren(...lines.map((l) => el('div', '', l)));
}

function onHover(info: PickingInfo): void {
  const id = info.layer?.id ?? '';
  if (id.startsWith(NODE_LAYER_PREFIX) && info.index >= 0) {
    const gkey = id.slice(NODE_LAYER_PREFIX.length);
    const n = renderedByKey.get(gkey);
    const r = renderCache.peek(gkey);
    if (n && r) {
      const i = r.sourceIndex ? r.sourceIndex[info.index]! : info.index;
      const p = n.points.positions;
      const [lng, lat] = mercatorToLngLat(n.originX + p[i * 3]! / n.groundScale, n.originY + p[i * 3 + 1]! / n.groundScale);
      const code = n.points.classification[i]!;
      const project = projectById.get(n.projectId);
      showReadout(
        formatPointInfo({
          lng,
          lat,
          z: p[i * 3 + 2]!,
          classCode: code,
          className: ASPRS_CLASSES.find((c) => c.code === code)?.name ?? 'Reserved or user-defined',
          project: project?.name ?? String(n.projectId),
          year: project?.year ?? null,
        }),
      );
      return;
    }
  }
  const f = info.object as Partial<FootprintFeature> | undefined;
  if (id === 'footprints' && f?.properties?.name) {
    showReadout(formatProjectInfo(f.properties.name, f.properties.year ?? null, f.properties.count ?? 0));
    return;
  }
  showReadout(null);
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
  if (box && catalog.length > 0 && outsideAllSurveys(box, catalog.map((p) => p.bbox))) setFileMessage(kind, { text: outsideMessage(kind, name), level: 'warn' });
}

async function setTrajectories(name: string, text: string, fly: boolean): Promise<void> {
  setFileMessage('trajectory', null);
  let readers: Awaited<ReturnType<typeof overlayReaders>>;
  try {
    readers = await overlayReaders();
  } catch (e) {
    return overlayError('trajectory', READER_FAILED, e);
  }
  let t: ReturnType<typeof readers.parseTrajectoryText>;
  try {
    t = readers.parseTrajectoryText(name, text);
  } catch (e) {
    return overlayError('trajectory', overlayErrorMessage('trajectory', name, e), e);
  }
  if (t.length === 0) return overlayError('trajectory', noLinesMessage(name));
  trajectoryFileName = name;
  overlays.setTrajectories(t, engine?.renderedNodes ?? [], performance.now());
  overlaysChanged();
  const b = overlays.trajectoryBounds();
  warnOutsideSurveys('trajectory', name, b);
  if (fly && b) {
    const vp = viewport().fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 80 });
    view.jumpTo({ longitude: vp.longitude, latitude: vp.latitude, zoom: Math.min(17, vp.zoom), pitch: 50, bearing: 0 });
  }
}

async function setCostmap(name: string, buf: ArrayBuffer): Promise<void> {
  setFileMessage('costmap', null);
  let readers: Awaited<ReturnType<typeof overlayReaders>>;
  try {
    readers = await overlayReaders();
  } catch (e) {
    return overlayError('costmap', READER_FAILED, e);
  }
  try {
    const c = await readers.loadCostmap(name, buf);
    overlays.setCostmap(c, engine?.renderedNodes ?? [], performance.now());
    overlaysChanged();
    warnOutsideSurveys('costmap', name, boxOfCorners(c.corners));
  } catch (e) {
    overlayError('costmap', overlayErrorMessage('costmap', name, e), e);
  }
}

async function loadSampleOverlays(): Promise<void> {
  const base = import.meta.env.BASE_URL;
  try {
    const [traj, tif] = await Promise.all([fetch(`${base}samples/trajectory.geojson`), fetch(`${base}samples/costmap.tif`)]);
    if (!traj.ok || !tif.ok) throw new Error(`HTTP ${traj.ok ? tif.status : traj.status}`);
    await setCostmap('costmap.tif', await tif.arrayBuffer());
    await setTrajectories('trajectory.geojson', await traj.text(), true);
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
    const vp = viewport().fitBounds([[p.bbox[0], p.bbox[1]], [p.bbox[2], p.bbox[3]]], { padding: 40 });
    longitude = vp.longitude;
    latitude = vp.latitude;
    fit = vp.zoom;
  }
  const zoom = placeZoom(p, fit);
  // Tilt only where points stream; a state-wide view shows the footprints from above.
  view.jumpTo({ longitude, latitude, zoom, pitch: zoom >= minZoom ? 45 : 0, bearing: 0 });
}

bindSearch({ form: byId('search', HTMLFormElement), input: byId('search-input', HTMLInputElement), results: byId('search-results', HTMLDivElement) }, goToPlace);
bindControls(settings, {
  changed: () => {
    updateLegend();
    scheduleRender();
  },
  engine: (o) => engine?.setOptions(o),
  trajectoryFile: async (f) => setTrajectories(f.name, await f.text(), true),
  costmapFile: async (f) => setCostmap(f.name, await f.arrayBuffer()),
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
  { goTo: (vs) => view.jumpTo(vs) },
);

if (import.meta.env.DEV || debug) window.__lidar = { stats, jumpTo: (vs) => view.jumpTo(vs), loadSampleOverlays };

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
    const json = await fetchJson(`${import.meta.env.BASE_URL}${CATALOG_PATH}`);
    catalog = parseCatalog(json);
    byName = new Map(catalog.map((p) => [p.name, p]));
    projectById = new Map(catalog.map((p) => [p.id, p]));
    // Keep the WGS84 geometry for display; add the parsed year for colour and labels.
    const features = isRecord(json) && Array.isArray(json.features) ? (json.features as unknown[]) : [];
    const display = features.flatMap((f) => {
      if (!isRecord(f) || !isRecord(f.properties)) return [];
      const p = byName.get(String(f.properties.name));
      return p ? [{ ...f, properties: { ...f.properties, year: p.year } }] : [];
    });
    footprints = new FootprintLayers(catalog, display, elevationLut);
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
