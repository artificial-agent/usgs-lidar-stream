import { WebMercatorViewport, type Layer, type MapViewState, type PickingInfo } from '@deck.gl/core';
import { GeoJsonLayer, PathLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { parseCatalog, type Catalog } from './catalog/catalog';
import { buildViridisLut } from './color/colormap';
import { ASPRS_CLASSES, buildClassificationLut, classFilterIndices, colorize, gather, intensityRange, PROJECT_PALETTE, type ColorMode } from './color/modes';
import { groundElevationNear, sampledZRange } from './color/range';
import { DEFAULT_ENGINE_OPTIONS, placed, StreamEngine, type LoadedNode } from './engine/engine';
import { buildGeocodeUrl, MIN_REQUEST_INTERVAL_MS, parseGeocodeResults, placeZoom, usesCentre, type Place } from './geocode/geocode';
import { lngLatToMercator, mercatorToLngLat } from './geo/mercator';
import { bboxIntersects, type Bbox } from './geo/polygon';
import { adaptivePointSize } from './lod/pointSize';
import { intersectIndices, uncoveredIndices } from './overlap/occupancy';
import { costmapCells, type CellMesh } from './overlays/costmap';
import { buildHeightGrid, drapeLine, fillHoles, sampleHeight, type HeightGrid } from './overlays/drape';
import { loadCostmap, parseTrajectoryText, type Costmap } from './overlays/loaders';
import { trajectoriesBounds, type Trajectory } from './overlays/trajectory';
import { cameraFromViewport, viewBboxMercator } from './render/camera';
import { nodeLayer, nodeRenderData, type NodeRenderData } from './render/pointLayer';
import { createMapDeckView } from './render/view';
import { formatHud } from './ui/hud';
import { DecodePool } from './worker/pool';

const CATALOG_URL = 'https://raw.githubusercontent.com/hobuinc/usgs-lidar/master/boundaries/resources.geojson';
const BASEMAP = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';
const DEFAULT_VIEW: MapViewState = { longitude: -104.99, latitude: 39.74, zoom: 12.5, pitch: 45, bearing: 0 };

interface Settings {
  colorMode: ColorMode;
  groundOnly: boolean;
  pointSize: number;
  adaptiveSize: boolean;
  targetPx: number;
  budget: number;
  footprints: boolean;
  costmapOpacity: number;
}

/** Stats for the HUD and the Playwright test. */
export interface AppStats {
  pointsLoaded: number;
  nodesRendered: number;
  inFlight: number;
  settled: boolean;
  settledMs: number | null;
  firstPointsMs: number | null;
  fps: number;
  activeProjects: string[];
  errors: string[];
  zShift: number;
}

declare global {
  interface Window {
    __lidar: { stats: AppStats; jumpTo(vs: MapViewState): void; loadSampleOverlays(): Promise<void>; map: unknown };
  }
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

/** View state from the URL hash: #lng,lat,zoom[,pitch[,bearing]]. */
function parseHash(hash: string): MapViewState | null {
  const v = hash.replace(/^#/, '').split(',').map(Number);
  if (v.length < 3 || v.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
  return { longitude: v[0]!, latitude: v[1]!, zoom: v[2]!, pitch: Number.isFinite(v[3]) ? v[3]! : 0, bearing: Number.isFinite(v[4]) ? v[4]! : 0 };
}

function formatHash(vs: MapViewState): string {
  return `#${vs.longitude.toFixed(5)},${vs.latitude.toFixed(5)},${vs.zoom.toFixed(2)},${(vs.pitch ?? 0).toFixed(0)},${(vs.bearing ?? 0).toFixed(0)}`;
}

const settings: Settings = {
  colorMode: 'elevation',
  groundOnly: false,
  pointSize: 2,
  adaptiveSize: true,
  targetPx: DEFAULT_ENGINE_OPTIONS.targetPx,
  budget: DEFAULT_ENGINE_OPTIONS.pointBudget,
  footprints: true,
  costmapOpacity: 0.55,
};
const budgetParam = Number(new URLSearchParams(location.search).get('budget'));
if (budgetParam > 0) settings.budget = budgetParam * 1e6;

const stats: AppStats = {
  pointsLoaded: 0,
  nodesRendered: 0,
  inFlight: 0,
  settled: false,
  settledMs: null,
  firstPointsMs: null,
  fps: 0,
  activeProjects: [],
  errors: [],
  zShift: 0,
};

let viewState: MapViewState = parseHash(location.hash) ?? DEFAULT_VIEW;
let zShift = 0;
let zRange: [number, number] | null = null;
let zRangeAt = 0;
let catalog: Catalog = [];
let footprintData: unknown[] = [];
let engine: StreamEngine | null = null;
let trajectories: Trajectory[] = [];
let draped: (Float64Array | null)[] = [];
let costmap: Costmap | null = null;
/** Costmap cells draped on the point cloud; rebuilt when the heights or zShift change. */
let costmapMesh: { mesh: CellMesh; zShift: number; gridAt: number } | null = null;
let costmapGrid: HeightGrid | null = null;
let costmapGridAt = 0;
let legendProjects = '';
const intensityRanges = new Map<number, [number, number]>();
const renderCache = new Map<string, { sig: string; data: NodeRenderData; hidden: number }>();
/** Point layers from the last frame; reused while their inputs stay the same. */
const layerCache = new Map<string, { layer: Layer; data: NodeRenderData; size: number; zShift: number }>();
const elevationLut = buildViridisLut();
const classLut = buildClassificationLut();

const view = createMapDeckView({
  mapContainer: $('map'),
  deckCanvas: $<HTMLCanvasElement>('deck'),
  style: BASEMAP,
  initialViewState: viewState,
  getTooltip: tooltip,
  onBasemapError: (m) => stats.errors.push(m),
});

const workerCount = Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 2));
const pool = new DecodePool(workerCount, () => new Worker(new URL('./worker/decode.worker.ts', import.meta.url), { type: 'module' }));

function viewport(): WebMercatorViewport {
  const c = $<HTMLCanvasElement>('deck');
  return new WebMercatorViewport({ ...viewState, width: c.clientWidth || 1, height: c.clientHeight || 1 });
}

function pushView(): void {
  if (!engine) return;
  const vp = viewport();
  engine.setView({ camera: cameraFromViewport(vp, zShift), bbox: viewBboxMercator(vp), zoom: viewState.zoom });
}

let viewTimer: ReturnType<typeof setTimeout> | null = null;
let hashTimer: ReturnType<typeof setTimeout> | null = null;
view.onViewChange((vs) => {
  viewState = vs;
  // Throttle (not debounce), so streaming follows a long pan.
  viewTimer ??= setTimeout(() => {
    viewTimer = null;
    pushView();
  }, 120);
  if (hashTimer) clearTimeout(hashTimer);
  hashTimer = setTimeout(() => history.replaceState(null, '', `${location.search}${formatHash(viewState)}`), 300);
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

let zShiftAt = 0;
/** Keeps the local ground near z = 0, where the flat basemap is. At most twice a second. */
function updateZShift(nodes: readonly LoadedNode[]): void {
  const now = performance.now();
  if (now - zShiftAt < 500) return;
  zShiftAt = now;
  const [cx, cy] = lngLatToMercator(viewState.longitude, viewState.latitude);
  const near = nodes.filter((n) => n.depth <= 6 && cx >= n.bounds[0] && cx <= n.bounds[3] && cy >= n.bounds[1] && cy <= n.bounds[4]);
  const radius = Math.min(5000, Math.max(100, 40_000_000 / 2 ** viewState.zoom));
  const g = groundElevationNear(near.map(placed), cx, cy, radius);
  if (g !== null && Math.abs(-g - zShift) > 10) {
    zShift = -g;
    setTimeout(pushView, 0);
  }
}

function updateZRange(nodes: readonly LoadedNode[]): void {
  const now = performance.now();
  if (zRange && now - zRangeAt < 3000) return;
  const r = sampledZRange(nodes.map(placed), 0.02, 0.98, 200_000);
  if (!r) return;
  zRangeAt = now;
  const span = zRange ? zRange[1] - zRange[0] : 0;
  if (!zRange || Math.abs(r[0] - zRange[0]) > span * 0.05 || Math.abs(r[1] - zRange[1]) > span * 0.05) {
    zRange = r;
    renderLegend();
  }
}

function nodeData(n: LoadedNode): NodeRenderData {
  const usesZ = settings.colorMode === 'elevation' || (settings.colorMode === 'rgb' && !n.hasRgb);
  let ir = intensityRanges.get(n.projectId);
  if (!ir && n.points.count > 1000) {
    ir = intensityRange(n.points.intensity, 0.02, 0.98);
    intensityRanges.set(n.projectId, ir);
  }
  const cov = engine?.coverageOf(n) ?? null;
  const sig = `${settings.colorMode}|${settings.groundOnly}|${usesZ && zRange ? zRange.join() : ''}|${settings.colorMode === 'intensity' && ir ? ir.join() : ''}|${cov?.maskHash ?? ''}`;
  const hit = renderCache.get(n.gkey);
  if (hit && hit.sig === sig) return hit.data;
  const colors = colorize(n.points, {
    mode: settings.colorMode,
    zRange: zRange ?? [n.points.zMin, n.points.zMax],
    intensityRange: ir ?? [0, 65535],
    elevationLut,
    classLut,
    projectColor: PROJECT_PALETTE[n.projectId % PROJECT_PALETTE.length]!,
  });
  // Hide points where newer projects have data, then apply the class filter.
  const uncovered = cov ? uncoveredIndices(n.points.positions, n.originX, n.originY, n.groundScale, cov.bbox, cov.res, cov.mask) : null;
  const ground = settings.groundOnly ? classFilterIndices(n.points.classification, new Set([2])) : null;
  const idx = intersectIndices(uncovered, ground);
  const positions = idx ? gather(n.points.positions, 3, idx, (k) => new Float32Array(k)) : n.points.positions;
  const cols = idx ? gather(colors, 3, idx, (k) => new Uint8Array(k)) : colors;
  const data = nodeRenderData(positions, cols);
  renderCache.set(n.gkey, { sig, data, hidden: uncovered ? n.points.count - uncovered.length : 0 });
  return data;
}

function yearColor(year: number | null, alpha: number): [number, number, number, number] {
  if (year === null) return [150, 150, 150, alpha];
  const t = Math.max(0, Math.min(1, (year - 2006) / 19));
  const k = Math.round(t * 255) * 3;
  return [elevationLut[k]!, elevationLut[k + 1]!, elevationLut[k + 2]!, alpha];
}

interface Label {
  readonly position: [number, number];
  readonly text: string;
}

interface FootprintFeature {
  readonly properties: { readonly name: string; readonly year: number | null; readonly count?: number };
}

function footprintLayers(active: ReadonlySet<string>): Layer[] {
  if (!settings.footprints || footprintData.length === 0) return [];
  const vb = viewBboxMercator(viewport());
  const labels: Label[] = [];
  const close = viewState.zoom >= 8;
  for (const p of catalog) {
    if (!bboxIntersects(p.bbox, vb)) continue;
    // Label the centre of the largest part of the footprint.
    let best = p.polygonBboxes[0]!;
    for (const b of p.polygonBboxes) if ((b[2] - b[0]) * (b[3] - b[1]) > (best[2] - best[0]) * (best[3] - best[1])) best = b;
    const [lng, lat] = mercatorToLngLat((best[0] + best[2]) / 2, (best[1] + best[3]) / 2);
    labels.push({ position: [lng, lat], text: close ? `${p.name} (${p.year ?? 'year n/a'})` : String(p.year ?? 'n/a') });
    if (labels.length >= 250) break;
  }
  const activeKey = [...active].join('|');
  return [
    new GeoJsonLayer({
      id: 'footprints',
      data: footprintData as never,
      stroked: true,
      filled: true,
      pickable: true,
      // No fill where points stream: it would tint them.
      getFillColor: (f: FootprintFeature) => yearColor(f.properties.year, viewState.zoom >= DEFAULT_ENGINE_OPTIONS.minZoom ? 0 : 28),
      getLineColor: (f: FootprintFeature) => yearColor(f.properties.year, active.has(f.properties.name) ? 255 : 150),
      getLineWidth: (f: FootprintFeature) => (active.has(f.properties.name) ? 2 : 1),
      lineWidthUnits: 'pixels',
      updateTriggers: { getFillColor: [activeKey, viewState.zoom >= DEFAULT_ENGINE_OPTIONS.minZoom], getLineColor: activeKey, getLineWidth: activeKey },
      parameters: { depthCompare: 'always', depthWriteEnabled: false },
    }),
    new TextLayer<Label>({
      id: 'footprint-labels',
      data: labels,
      getPosition: (d) => d.position,
      getText: (d) => d.text,
      getSize: close ? 12 : 11,
      getColor: [235, 235, 235, 230],
      background: true,
      getBackgroundColor: [0, 0, 0, 150],
      backgroundPadding: [3, 1],
      fontFamily: 'system-ui, sans-serif',
      parameters: { depthCompare: 'always', depthWriteEnabled: false },
    }),
  ];
}

function tooltip(info: PickingInfo): string | null {
  const o = info.object as Partial<FootprintFeature> | undefined;
  const p = o?.properties;
  if (!p?.name) return null;
  return `${p.name}\nacquired ${p.year ?? 'unknown'}\n${((p.count ?? 0) / 1e9).toFixed(2)} billion points`;
}

let drapeAt = 0;
function updateDrape(nodes: readonly LoadedNode[], force: boolean): void {
  if (trajectories.length === 0) return;
  const now = performance.now();
  if (!force && now - drapeAt < 1000) return;
  drapeAt = now;
  const b = trajectoriesBounds(trajectories);
  if (!b) return;
  const [x0, y0] = lngLatToMercator(b[0], b[1]);
  const [x1, y1] = lngLatToMercator(b[2], b[3]);
  const pad = 100;
  const box: Bbox = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  const cell = Math.max(2, Math.max(box[2] - box[0], box[3] - box[1]) / 1024);
  const near = nodes.filter((n) => bboxIntersects([n.bounds[0], n.bounds[1], n.bounds[3], n.bounds[4]], box));
  if (near.length === 0) return;
  const grid = fillHoles(buildHeightGrid(near.map(placed), box, cell), 64);
  draped = trajectories.map((t) => drapeLine(t.coords, grid, 1.5));
}

/** Height grid under the costmap, from the loaded points; at most once a second. */
function updateCostmapGrid(nodes: readonly LoadedNode[], force: boolean): void {
  if (!costmap) return;
  const now = performance.now();
  if (!force && now - costmapGridAt < 1000) return;
  const merc = costmap.corners.map(([lng, lat]) => lngLatToMercator(lng, lat));
  const box: Bbox = [Math.min(...merc.map((m) => m[0])), Math.min(...merc.map((m) => m[1])), Math.max(...merc.map((m) => m[0])), Math.max(...merc.map((m) => m[1]))];
  const near = nodes.filter((n) => bboxIntersects([n.bounds[0], n.bounds[1], n.bounds[3], n.bounds[4]], box));
  if (near.length === 0) return;
  costmapGridAt = now;
  costmapGrid = fillHoles(buildHeightGrid(near.map(placed), box, Math.max(2, Math.max(box[2] - box[0], box[3] - box[1]) / 512)), 64);
}

function costmapLayer(): Layer | null {
  if (!costmap) return null;
  if (!costmapMesh || costmapMesh.zShift !== zShift || costmapMesh.gridAt !== costmapGridAt) {
    const grid = costmapGrid;
    // Half a metre above the ground; on the reference ground where no point has loaded yet.
    const heightAt = (lng: number, lat: number): number => {
      const [x, y] = lngLatToMercator(lng, lat);
      const h = grid ? sampleHeight(grid, x, y) : NaN;
      return (Number.isNaN(h) ? -zShift : h) + zShift + 0.5;
    };
    costmapMesh = { mesh: costmapCells(costmap.rgba, costmap.width, costmap.height, costmap.corners, 256, heightAt), zShift, gridAt: costmapGridAt };
  }
  const m = costmapMesh.mesh;
  return new SolidPolygonLayer({
    id: 'costmap',
    data: {
      length: m.length,
      startIndices: m.startIndices,
      attributes: { getPolygon: { value: m.positions, size: 3 }, getFillColor: { value: m.colors, size: 4, normalized: true } },
    } as never,
    positionFormat: 'XYZ',
    _normalize: false,
    extruded: false,
    opacity: settings.costmapOpacity,
    // Drawn over the points: a costmap is read, not occluded.
    parameters: { depthCompare: 'always', depthWriteEnabled: false },
  });
}

function overlayLayers(): Layer[] {
  const out: Layer[] = [];
  const cm = costmapLayer();
  if (cm) out.push(cm);
  if (trajectories.length > 0) {
    const data = trajectories.map((t, i) => {
      const d = draped[i];
      const n = t.coords.length / 2;
      const path = new Float64Array(n * 3);
      for (let k = 0; k < n; k++) {
        path[k * 3] = t.coords[k * 2]!;
        path[k * 3 + 1] = t.coords[k * 2 + 1]!;
        // Without a drape (no points yet), the line lies on the reference ground.
        path[k * 3 + 2] = d ? d[k * 3 + 2]! + zShift : 0;
      }
      return { name: t.name, path };
    });
    out.push(
      new PathLayer<{ name: string; path: Float64Array }>({
        id: 'trajectories',
        data,
        positionFormat: 'XYZ',
        getPath: (d) => d.path as unknown as number[],
        getColor: [255, 64, 160, 255],
        getWidth: 4,
        widthUnits: 'pixels',
        jointRounded: true,
        capRounded: true,
        billboard: true,
        // Always visible, also under a forest canopy.
        parameters: { depthCompare: 'always' },
      }),
    );
  }
  return out;
}

function render(): void {
  const nodes = engine?.renderedNodes ?? [];
  if (nodes.length > 0) {
    updateZShift(nodes);
    updateZRange(nodes);
    updateDrape(nodes, false);
    updateCostmapGrid(nodes, false);
  }
  const sel = engine?.selection;
  const size = settings.adaptiveSize && sel ? adaptivePointSize(sel, settings.targetPx, settings.pointSize, settings.pointSize * 4) : settings.pointSize;
  const live = new Set<string>();
  const pointLayers = nodes.map((n) => {
    live.add(n.gkey);
    const data = nodeData(n);
    const hit = layerCache.get(n.gkey);
    if (hit && hit.data === data && hit.size === size && hit.zShift === zShift) return hit.layer;
    const layer = nodeLayer(n.gkey, n.originLngLat, data, size, zShift);
    layerCache.set(n.gkey, { layer, data, size, zShift });
    return layer;
  });
  for (const k of [...renderCache.keys()]) if (!live.has(k)) renderCache.delete(k);
  for (const k of [...layerCache.keys()]) if (!live.has(k)) layerCache.delete(k);
  view.setLayers([...footprintLayers(new Set(engine?.stats.activeProjects ?? [])), ...pointLayers, ...overlayLayers()]);
}

function bufferBytes(nodes: readonly LoadedNode[]): number {
  let b = 0;
  for (const n of nodes) {
    const p = n.points;
    b += p.positions.byteLength + p.intensity.byteLength + p.classification.byteLength + (p.rgb?.byteLength ?? 0);
  }
  for (const r of renderCache.values()) b += r.data.attributes.getColor.value.byteLength;
  return b;
}

function onEngineChange(): void {
  const s = engine!.stats;
  stats.pointsLoaded = s.pointsRendered;
  stats.nodesRendered = s.nodesRendered;
  stats.inFlight = s.inFlight;
  stats.activeProjects = s.activeProjects;
  stats.firstPointsMs = s.firstPointsMs;
  stats.settled = s.settled && s.pointsRendered > 0;
  stats.zShift = zShift;
  stats.errors = [...s.errors];
  // Milliseconds since page navigation start.
  if (stats.settled && stats.settledMs === null) stats.settledMs = performance.now();
  if (settings.colorMode === 'project' && legendProjects !== s.activeProjects.join('|')) {
    legendProjects = s.activeProjects.join('|');
    renderLegend();
  }
  scheduleRender();
}

// HUD and FPS.
let frames = 0;
let lastFps = performance.now();
function tick(now: number): void {
  frames++;
  if (now - lastFps >= 1000) {
    stats.fps = (frames * 1000) / (now - lastFps);
    frames = 0;
    lastFps = now;
    const s = engine?.stats;
    const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    $('hud').textContent = formatHud({
      pointsRendered: s?.pointsRendered ?? 0,
      pointsResident: s?.pointsResident ?? 0,
      pointBudget: settings.budget,
      nodesRendered: s?.nodesRendered ?? 0,
      nodesResident: s?.nodesResident ?? 0,
      inFlight: s?.inFlight ?? 0,
      hierarchyInFlight: s?.hierarchyInFlight ?? 0,
      bytesFetched: s?.bytesFetched ?? 0,
      pointsHidden: [...renderCache.values()].reduce((a, r) => a + r.hidden, 0),
      nodesSkipped: s?.nodesSkippedCovered ?? 0,
      bufferBytes: engine ? bufferBytes(engine.renderedNodes) : 0,
      jsHeapBytes: mem ? mem.usedJSHeapSize : null,
      fps: stats.fps,
      firstPointsMs: s?.firstPointsMs ?? null,
      zoom: viewState.zoom,
      minZoom: DEFAULT_ENGINE_OPTIONS.minZoom,
      activeProjects: s?.activeProjects ?? [],
      projectsLoading: s?.projectsLoading ?? 0,
      zShift,
      errors: stats.errors,
    });
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

function renderLegend(): void {
  const el = $('legend');
  if (settings.colorMode === 'classification') {
    const shown = [1, 2, 3, 4, 5, 6, 7, 9, 17, 18];
    el.innerHTML = ASPRS_CLASSES.filter((c) => shown.includes(c.code))
      .map((c) => `<div class="cls"><span class="sw" style="background:rgb(${c.rgb.join(',')})"></span>${c.code} ${c.name}</div>`)
      .join('');
    return;
  }
  if (settings.colorMode === 'elevation' || settings.colorMode === 'rgb') {
    const stops = Array.from({ length: 9 }, (_, i) => {
      const k = Math.round((i / 8) * 255) * 3;
      return `rgb(${elevationLut[k]},${elevationLut[k + 1]},${elevationLut[k + 2]})`;
    });
    const lo = zRange ? `${zRange[0].toFixed(0)} m` : '';
    const hi = zRange ? `${zRange[1].toFixed(0)} m` : '';
    const note = settings.colorMode === 'rgb' ? '<div class="hint">Nodes without RGB use elevation.</div>' : '';
    el.innerHTML = `<div class="ramp" style="background:linear-gradient(90deg,${stops.join(',')})"></div><div class="ends"><span>${lo}</span><span>elevation</span><span>${hi}</span></div>${note}`;
    return;
  }
  if (settings.colorMode === 'project') {
    const names = engine?.stats.activeProjects ?? [];
    const ids = new Map(catalog.map((p) => [p.name, p]));
    el.innerHTML = names
      .map((n) => {
        const p = ids.get(n);
        const c = PROJECT_PALETTE[(p?.id ?? 0) % PROJECT_PALETTE.length]!;
        return `<div class="cls"><span class="sw" style="background:rgb(${c.join(',')})"></span>${n}</div>`;
      })
      .join('') || '<div class="hint">No active project.</div>';
    return;
  }
  el.innerHTML = '<div class="ramp" style="background:linear-gradient(90deg,#000,#fff)"></div><div class="ends"><span>low</span><span>intensity (2-98 %)</span><span>high</span></div>';
}

function status(msg: string): void {
  $('status').textContent = msg;
}

function overlayInfo(): void {
  const parts: string[] = [];
  if (trajectories.length) parts.push(`${trajectories.length} trajectory line(s), ${trajectories.reduce((a, t) => a + t.coords.length / 2, 0)} vertices`);
  if (costmap) parts.push(`costmap ${costmap.width} x ${costmap.height} (EPSG:${costmap.epsg}), cost ${costmap.range[0].toFixed(2)} to ${costmap.range[1].toFixed(2)}`);
  $('overlay-info').textContent = parts.join('; ');
}

async function setTrajectories(name: string, text: string, fly: boolean): Promise<void> {
  try {
    const t = parseTrajectoryText(name, text);
    if (t.length === 0) throw new Error(`${name}: no lines found`);
    trajectories = t;
    draped = t.map(() => null);
    updateDrape(engine?.renderedNodes ?? [], true);
    overlayInfo();
    const b = trajectoriesBounds(t);
    if (fly && b) {
      const vp = viewport().fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 80 });
      view.jumpTo({ longitude: vp.longitude, latitude: vp.latitude, zoom: Math.min(17, vp.zoom), pitch: 50, bearing: 0 });
    }
    scheduleRender();
  } catch (e) {
    status(e instanceof Error ? e.message : String(e));
  }
}

async function setCostmap(name: string, buf: ArrayBuffer): Promise<void> {
  try {
    costmap = await loadCostmap(name, buf);
    costmapMesh = null;
    costmapGrid = null;
    updateCostmapGrid(engine?.renderedNodes ?? [], true);
    overlayInfo();
    scheduleRender();
  } catch (e) {
    status(e instanceof Error ? e.message : String(e));
  }
}

async function loadSampleOverlays(): Promise<void> {
  const base = import.meta.env.BASE_URL;
  const [traj, tif] = await Promise.all([fetch(`${base}samples/trajectory.geojson`), fetch(`${base}samples/costmap.tif`)]);
  await setCostmap('costmap.tif', await tif.arrayBuffer());
  await setTrajectories('trajectory.geojson', await traj.text(), true);
}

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
  view.jumpTo({ longitude, latitude, zoom, pitch: zoom >= DEFAULT_ENGINE_OPTIONS.minZoom ? 45 : 0, bearing: 0 });
}

let searchAbort: AbortController | null = null;
let lastSearchAt = -Infinity;

/** One Nominatim request per Enter or Go, at most one per second (Nominatim usage policy). */
async function search(query: string): Promise<void> {
  const url = buildGeocodeUrl(query);
  const out = $('search-results');
  if (!url) return;
  searchAbort?.abort();
  const ctrl = new AbortController();
  searchAbort = ctrl;
  const wait = lastSearchAt + MIN_REQUEST_INTERVAL_MS - performance.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  if (ctrl.signal.aborted) return;
  lastSearchAt = performance.now();
  out.textContent = 'Searching...';
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`place search: HTTP ${res.status}`);
    const places = parseGeocodeResults(await res.json());
    out.textContent = '';
    if (places.length === 0) {
      out.textContent = `No place in the United States matches "${query.trim()}".`;
      return;
    }
    goToPlace(places[0]!);
    // Offer the other matches (for example a county or a town of the same name in another state).
    for (const [i, p] of places.entries()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `${i === 0 ? 'Showing: ' : ''}${p.label} (${p.kind})`;
      b.onclick = () => goToPlace(p);
      out.append(b);
    }
    const credit = document.createElement('div');
    credit.className = 'hint';
    credit.textContent = 'Search by OpenStreetMap Nominatim';
    out.append(credit);
  } catch (e) {
    if (ctrl.signal.aborted) return;
    out.textContent = e instanceof Error ? e.message : String(e);
  }
}

function bindUi(): void {
  $<HTMLFormElement>('search').onsubmit = (ev) => {
    ev.preventDefault();
    void search($<HTMLInputElement>('search-input').value);
  };
  const mode = $<HTMLSelectElement>('color-mode');
  mode.onchange = () => {
    settings.colorMode = mode.value as ColorMode;
    renderLegend();
    scheduleRender();
  };
  const ground = $<HTMLInputElement>('ground-only');
  ground.onchange = () => {
    settings.groundOnly = ground.checked;
    scheduleRender();
  };
  const size = $<HTMLInputElement>('point-size');
  size.oninput = () => {
    settings.pointSize = Number(size.value);
    scheduleRender();
  };
  const adaptive = $<HTMLInputElement>('adaptive-size');
  adaptive.onchange = () => {
    settings.adaptiveSize = adaptive.checked;
    scheduleRender();
  };
  const target = $<HTMLInputElement>('target-px');
  target.onchange = () => {
    settings.targetPx = Number(target.value);
    engine?.setOptions({ targetPx: settings.targetPx });
  };
  const budget = $<HTMLInputElement>('budget');
  budget.value = String(settings.budget / 1e6);
  budget.onchange = () => {
    const v = Number(budget.value);
    if (!(v > 0)) return;
    settings.budget = v * 1e6;
    engine?.setOptions({ pointBudget: settings.budget });
  };
  const fp = $<HTMLInputElement>('footprints');
  fp.onchange = () => {
    settings.footprints = fp.checked;
    scheduleRender();
  };
  const op = $<HTMLInputElement>('costmap-opacity');
  op.oninput = () => {
    settings.costmapOpacity = Number(op.value);
    scheduleRender();
  };
  $<HTMLInputElement>('trajectory-file').onchange = async (ev) => {
    const f = (ev.target as HTMLInputElement).files?.[0];
    if (f) await setTrajectories(f.name, await f.text(), true);
  };
  $<HTMLInputElement>('costmap-file').onchange = async (ev) => {
    const f = (ev.target as HTMLInputElement).files?.[0];
    if (f) await setCostmap(f.name, await f.arrayBuffer());
  };
  $('sample-overlays').onclick = () => void loadSampleOverlays();
  $('clear-overlays').onclick = () => {
    trajectories = [];
    draped = [];
    costmap = null;
    $('overlay-info').textContent = '';
    scheduleRender();
  };
  renderLegend();
}

// `map` is exposed for diagnostics from the browser console and tests.
window.__lidar = { stats, jumpTo: (vs) => view.jumpTo(vs), loadSampleOverlays, map: view.map };
bindUi();

async function start(): Promise<void> {
  status('Loading the project index...');
  const res = await fetch(CATALOG_URL);
  if (!res.ok) throw new Error(`project index: HTTP ${res.status}`);
  const json = (await res.json()) as { features: { properties: Record<string, unknown> }[] };
  catalog = parseCatalog(json);
  // Keep the WGS84 geometry for display; add the parsed year for colour and labels.
  const years = new Map(catalog.map((p) => [p.name, p.year]));
  footprintData = json.features.map((f) => ({ ...f, properties: { ...f.properties, year: years.get(String(f.properties.name)) ?? null } }));
  status('');
  engine = new StreamEngine(catalog, pool, { ...DEFAULT_ENGINE_OPTIONS, pointBudget: settings.budget, targetPx: settings.targetPx }, onEngineChange);
  pushView();
  scheduleRender();
}

start().catch((e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e);
  stats.errors.push(msg);
  status(msg);
  console.error(msg);
});
