import type { Layer, WebMercatorViewport } from '@deck.gl/core';
import { GeoJsonLayer, TextLayer } from '@deck.gl/layers';
import type { Catalog, ProjectEntry } from '../catalog/catalog';
import { displayName } from '../catalog/displayName';
import type { ColorLut } from '../color/colormap';
import { YEAR_RANGE } from '../config';
import { mercatorToLngLat } from '../geo/mercator';
import { bboxIntersects, type Bbox } from '../geo/polygon';
import { labelPolicy, placeLabels, type LabelCandidate } from './labels';

type Rgba = [number, number, number, number];

/** Colour of an acquisition year on the year table (see buildYearLut); grey for an unknown year. */
export function yearColor(lut: ColorLut, year: number | null, alpha: number): Rgba {
  if (year === null) return [150, 150, 150, alpha];
  const t = Math.max(0, Math.min(1, (year - YEAR_RANGE[0]) / (YEAR_RANGE[1] - YEAR_RANGE[0])));
  const k = Math.round(t * 255) * 3;
  return [lut[k]!, lut[k + 1]!, lut[k + 2]!, alpha];
}

export interface FootprintFeature {
  readonly properties: { readonly name: string; readonly year: number | null; readonly count?: number };
}

/** Outline colour under the pointer (accent, see --accent in index.html). */
const HIGHLIGHT: Rgba = [92, 200, 224, 120];

// Constant props and accessors. deck.gl compares some props by reference (a
// new array of the label padding is a changed prop), and a new layer each
// frame makes it compute its buffers again.
const NO_DEPTH = { depthCompare: 'always', depthWriteEnabled: false } as const;
const LABEL_COLOR: Rgba = [235, 235, 235, 230];
const LABEL_BACKGROUND: Rgba = [0, 0, 0, 160];
const LABEL_PADDING: [number, number] = [3, 1];
const labelPosition = (d: Label): [number, number] => d.position;
const labelText = (d: Label): string => d.text;

interface Label {
  readonly position: [number, number];
  readonly text: string;
}

/** Centre of the largest part of each footprint, in lng/lat; computed once. */
function labelAnchors(catalog: Catalog): Map<number, [number, number]> {
  const out = new Map<number, [number, number]>();
  for (const p of catalog) {
    let best = p.polygonBboxes[0]!;
    for (const b of p.polygonBboxes) if ((b[2] - b[0]) * (b[3] - b[1]) > (best[2] - best[0]) * (best[3] - best[1])) best = b;
    out.set(p.id, mercatorToLngLat((best[0] + best[2]) / 2, (best[1] + best[3]) / 2));
  }
  return out;
}

const area = (b: Bbox): number => (b[2] - b[0]) * (b[3] - b[1]);
/** Text width estimate in pixels for the label font. */
const textWidth = (s: string, size: number): number => s.length * size * 0.58 + 8;

/** Screen area of a box in EPSG:3857, px² (from two corners; good enough to rank and filter). */
function screenArea(vp: WebMercatorViewport, b: Bbox): number {
  const [x0, y0] = vp.project(mercatorToLngLat(b[0], b[1]));
  const [x1, y1] = vp.project(mercatorToLngLat(b[2], b[3]));
  return Math.abs((x1! - x0!) * (y1! - y0!));
}

export interface FootprintView {
  readonly viewport: WebMercatorViewport;
  readonly viewBbox: Bbox;
  /** Names of the projects that stream points. */
  readonly active: ReadonlySet<string>;
  /** True when points stream (no fill: it would tint them). */
  readonly streaming: boolean;
}

/**
 * Project outlines coloured by year, with labels that do not overlap. The
 * GeoJSON layer is created once per change of the active set; the labels
 * follow the camera. Below the streaming zoom, an outline is pickable: it
 * lights up under the pointer, and a click flies to it.
 *
 * Both layers stay the same objects while their content stays the same, so
 * that deck.gl computes no buffers again (all footprints have many vertices).
 */
export class FootprintLayers {
  private readonly anchors: Map<number, [number, number]>;
  private readonly names: Map<number, string>;
  private outline: { key: string; layer: Layer } | null = null;
  private labels: { key: string; layer: Layer } | null = null;

  constructor(
    private readonly catalog: Catalog,
    private readonly features: readonly unknown[],
    private readonly lut: ColorLut,
  ) {
    this.anchors = labelAnchors(catalog);
    // Plain hyphen: the label font atlas has ASCII characters only.
    this.names = new Map(catalog.map((p) => [p.id, displayName(p.name, p.year).replace('–', '-')]));
  }

  layers(v: FootprintView): Layer[] {
    return [this.outlineLayer(v), this.labelLayer(v)];
  }

  /**
   * Drops the kept layers. Call it when the layers leave the scene: deck.gl
   * finalizes a layer that leaves its list, and a finalized layer cannot come back.
   */
  forget(): void {
    this.outline = null;
    this.labels = null;
  }

  private outlineLayer(v: FootprintView): Layer {
    const activeKey = [...v.active].join('|');
    const key = `${activeKey}#${v.streaming}`;
    if (this.outline?.key === key) return this.outline.layer;
    const { active, streaming } = v;
    const lut = this.lut;
    const layer = new GeoJsonLayer({
      id: 'footprints',
      // GeoJSON features as parsed from the index; deck.gl reads them without a copy.
      data: this.features as never,
      stroked: true,
      filled: true,
      pickable: !streaming,
      autoHighlight: !streaming,
      highlightColor: HIGHLIGHT,
      // While points stream, the fill is fully transparent: skip its draw (the
      // fill layer stays, so that its triangles are not computed again later).
      _subLayerProps: { 'polygons-fill': { visible: !streaming } },
      getFillColor: (f: FootprintFeature) => yearColor(lut, f.properties.year, 18),
      // An active outline uses a light colour: a dark line over points looks like a gap in the data.
      getLineColor: (f: FootprintFeature) =>
        active.has(f.properties.name) ? [235, 235, 235, streaming ? 70 : 220] : yearColor(lut, f.properties.year, streaming ? 90 : 170),
      getLineWidth: (f: FootprintFeature) => (active.has(f.properties.name) && !streaming ? 2 : 1),
      lineWidthUnits: 'pixels',
      // Each colour or width is computed again only when its own inputs change:
      // the fill never; the line width not while points stream (1 px for all).
      updateTriggers: { getLineColor: key, getLineWidth: streaming ? 'streaming' : activeKey },
      parameters: NO_DEPTH,
    });
    this.outline = { key, layer };
    return layer;
  }

  private labelLayer(v: FootprintView): Layer {
    const policy = labelPolicy(v.viewport.zoom);
    const size = policy.names ? 12 : 11;
    const cands: LabelCandidate[] = [];
    const texts: Label[] = [];
    const ids: number[] = [];
    for (const p of this.catalog) {
      if (!bboxIntersects(p.bbox, v.viewBbox)) continue;
      if (policy.minArea > 0 && screenArea(v.viewport, p.bbox) < policy.minArea) continue;
      const pos = this.anchors.get(p.id)!;
      const [x, y] = v.viewport.project(pos);
      const text = policy.names ? this.names.get(p.id)! : String(p.year ?? '?');
      cands.push({ x: x!, y: y!, width: textWidth(text, size), height: size + 4, priority: priorityOf(p, v.active) });
      texts.push({ position: pos, text });
      ids.push(p.id);
    }
    const keep = placeLabels(cands, v.viewport.width, v.viewport.height, policy.gap, policy.max);
    // The same labels as in the last frame (the usual case while the camera moves): the same layer.
    const key = `${policy.names}|${keep.map((i) => ids[i]).join(',')}`;
    if (this.labels?.key === key) return this.labels.layer;
    const layer = new TextLayer<Label>({
      id: 'footprint-labels',
      data: keep.map((i) => texts[i]!),
      getPosition: labelPosition,
      getText: labelText,
      getSize: size,
      getColor: LABEL_COLOR,
      background: true,
      getBackgroundColor: LABEL_BACKGROUND,
      backgroundPadding: LABEL_PADDING,
      fontFamily: 'system-ui, sans-serif',
      parameters: NO_DEPTH,
    });
    this.labels = { key, layer };
    return layer;
  }
}

/** Active projects first, then larger footprints. */
function priorityOf(p: ProjectEntry, active: ReadonlySet<string>): number {
  return (active.has(p.name) ? 1e20 : 0) + area(p.bbox);
}
