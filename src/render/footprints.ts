import type { Layer, WebMercatorViewport } from '@deck.gl/core';
import { GeoJsonLayer, TextLayer } from '@deck.gl/layers';
import type { Catalog, ProjectEntry } from '../catalog/catalog';
import type { ColorLut } from '../color/colormap';
import { YEAR_RANGE } from '../config';
import { mercatorToLngLat } from '../geo/mercator';
import { bboxIntersects, type Bbox } from '../geo/polygon';
import { placeLabels, type LabelCandidate } from './labels';

type Rgba = [number, number, number, number];

/** Colour of an acquisition year on the viridis ramp; grey for an unknown year. */
export function yearColor(lut: ColorLut, year: number | null, alpha: number): Rgba {
  if (year === null) return [150, 150, 150, alpha];
  const t = Math.max(0, Math.min(1, (year - YEAR_RANGE[0]) / (YEAR_RANGE[1] - YEAR_RANGE[0])));
  const k = Math.round(t * 255) * 3;
  return [lut[k]!, lut[k + 1]!, lut[k + 2]!, alpha];
}

export interface FootprintFeature {
  readonly properties: { readonly name: string; readonly year: number | null; readonly count?: number };
}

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
 * follow the camera.
 */
export class FootprintLayers {
  private readonly anchors: Map<number, [number, number]>;
  private outline: { key: string; layer: Layer } | null = null;

  constructor(
    private readonly catalog: Catalog,
    private readonly features: readonly unknown[],
    private readonly lut: ColorLut,
  ) {
    this.anchors = labelAnchors(catalog);
  }

  layers(v: FootprintView): Layer[] {
    return [this.outlineLayer(v), this.labelLayer(v)];
  }

  private outlineLayer(v: FootprintView): Layer {
    const key = `${[...v.active].join('|')}#${v.streaming}`;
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
      getFillColor: (f: FootprintFeature) => yearColor(lut, f.properties.year, streaming ? 0 : 28),
      // An active outline uses a light colour: a dark line over points looks like a gap in the data.
      getLineColor: (f: FootprintFeature) => (active.has(f.properties.name) ? [235, 235, 235, streaming ? 70 : 220] : yearColor(lut, f.properties.year, streaming ? 90 : 160)),
      getLineWidth: (f: FootprintFeature) => (active.has(f.properties.name) && !streaming ? 2 : 1),
      lineWidthUnits: 'pixels',
      updateTriggers: { getFillColor: key, getLineColor: key, getLineWidth: key },
      parameters: { depthCompare: 'always', depthWriteEnabled: false },
    });
    this.outline = { key, layer };
    return layer;
  }

  private labelLayer(v: FootprintView): Layer {
    const close = v.viewport.zoom >= 8;
    const size = close ? 12 : 11;
    const cands: LabelCandidate[] = [];
    const texts: Label[] = [];
    for (const p of this.catalog) {
      if (!bboxIntersects(p.bbox, v.viewBbox)) continue;
      const pos = this.anchors.get(p.id)!;
      const [x, y] = v.viewport.project(pos);
      const text = close ? `${p.name} (${p.year ?? 'year n/a'})` : String(p.year ?? 'n/a');
      cands.push({ x: x!, y: y!, width: textWidth(text, size), height: size + 4, priority: priorityOf(p, v.active) });
      texts.push({ position: pos, text });
    }
    const keep = placeLabels(cands, v.viewport.width, v.viewport.height, 4, 120);
    return new TextLayer<Label>({
      id: 'footprint-labels',
      data: keep.map((i) => texts[i]!),
      getPosition: (d) => d.position,
      getText: (d) => d.text,
      getSize: size,
      getColor: [235, 235, 235, 230],
      background: true,
      getBackgroundColor: [0, 0, 0, 160],
      backgroundPadding: [3, 1],
      fontFamily: 'system-ui, sans-serif',
      parameters: { depthCompare: 'always', depthWriteEnabled: false },
    });
  }
}

/** Active projects first, then larger footprints. */
function priorityOf(p: ProjectEntry, active: ReadonlySet<string>): number {
  return (active.has(p.name) ? 1e20 : 0) + area(p.bbox);
}
