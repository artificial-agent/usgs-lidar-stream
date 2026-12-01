import {
  classesPresent,
  classFilterIndices,
  colorize,
  gather,
  intensityStretch,
  isLegacyScheme,
  PROJECT_PALETTE,
  type ClassScheme,
  type ColorMode,
  type IntensityStretch,
} from '../color/modes';
import type { ColorLut } from '../color/colormap';
import { applyShade } from '../color/shade';
import type { Coverage, LoadedNode } from '../engine/engine';
import { intersectIndices, uncoveredIndices } from '../overlap/occupancy';
import { nodeRenderData, type NodeRenderData } from './pointLayer';

export interface NodeStyle {
  readonly mode: ColorMode;
  readonly shading: boolean;
  /** 256-entry class filter: 1 = show. */
  readonly keep: Uint8Array;
  /** The same filter for the older USGS class schemes (see isLegacyScheme). */
  readonly keepLegacy: Uint8Array;
  /** True: points with the LAS withheld flag hide too. */
  readonly hideWithheld: boolean;
  /** Changes when `keep` changes. */
  readonly keepKey: string;
  /** Class colour table per class scheme. */
  readonly classLuts: Readonly<Record<ClassScheme, ColorLut>>;
  /** The class scheme of a survey (see classSchemeOf); constant per survey. */
  readonly schemeOf: (projectId: number) => ClassScheme;
  /** Used on the CPU only for a mode that cannot use the GPU path. */
  readonly elevationLut: ColorLut;
}

export interface NodeRender {
  readonly data: NodeRenderData;
  /** Index into the node points of each shown point, or null when all points show. */
  readonly sourceIndex: Uint32Array | null;
  /** Points hidden under newer data. */
  readonly hidden: number;
  /** True: the GPU maps z to colour; the colour attribute holds the shade only. */
  readonly gpuElevation: boolean;
}

/** True when a node in this mode takes its colour from z on the GPU. */
export function usesGpuElevation(mode: ColorMode, hasRgb: boolean): boolean {
  return mode === 'elevation' || (mode === 'rgb' && !hasRgb);
}

/** Grey colours from shade factors (or full white without shading); the GPU multiplies them by viridis. */
export function shadeGrey(shade: Uint8Array, shading: boolean): Uint8Array {
  const out = new Uint8Array(shade.length * 3);
  if (!shading) return out.fill(255);
  for (let i = 0; i < shade.length; i++) {
    const s = shade[i]!;
    out[i * 3] = s;
    out[i * 3 + 1] = s;
    out[i * 3 + 2] = s;
  }
  return out;
}

/**
 * Render data for one node. Pure: colours from the style, then the points
 * under newer data and the filtered classes leave.
 */
export function buildNodeRender(n: LoadedNode, cov: Coverage | null, style: NodeStyle, intensity: IntensityStretch): NodeRender {
  const scheme = style.schemeOf(n.projectId);
  const p = n.points;
  const gpuElevation = usesGpuElevation(style.mode, n.hasRgb);
  let colors: Uint8Array;
  if (gpuElevation) {
    colors = shadeGrey(p.shade, style.shading);
  } else {
    const base = colorize(p, {
      mode: style.mode,
      zRange: [p.zMin, p.zMax],
      intensity,
      elevationLut: style.elevationLut,
      classLut: style.classLuts[scheme],
      projectColor: PROJECT_PALETTE[n.projectId % PROJECT_PALETTE.length]!,
    });
    colors = style.shading ? applyShade(base, p.shade, 3) : base;
  }
  const uncovered = cov ? uncoveredIndices(p.positions, n.originX, n.originY, n.groundScale, cov.bbox, cov.res, cov.mask) : null;
  const keep = isLegacyScheme(scheme) ? style.keepLegacy : style.keep;
  const idx = intersectIndices(uncovered, classFilterIndices(p.classification, keep, style.hideWithheld ? p.withheld : null));
  const positions = idx ? gather(p.positions, 3, idx, (k) => new Float32Array(k)) : p.positions;
  const cols = idx ? gather(colors, 3, idx, (k) => new Uint8Array(k)) : colors;
  return { data: nodeRenderData(positions, cols), sourceIndex: idx, hidden: uncovered ? p.count - uncovered.length : 0, gpuElevation };
}

/**
 * Render data per node, rebuilt only when the style or the overlap mask of
 * the node changes. Also keeps the classes present per node and the intensity
 * range per project.
 */
export class NodeRenderCache {
  private readonly entries = new Map<string, { sig: string; render: NodeRender }>();
  private readonly classes = new Map<string, Uint8Array>();
  private readonly intensity = new Map<number, IntensityStretch>();

  get(n: LoadedNode, cov: Coverage | null, style: NodeStyle): NodeRender {
    const ir = this.intensityOf(n);
    const sig = `${style.mode}|${style.shading}|${style.keepKey}|${style.mode === 'intensity' ? `${ir.lo},${ir.hi},${ir.gamma}` : ''}|${cov?.maskHash ?? ''}`;
    const hit = this.entries.get(n.gkey);
    if (hit && hit.sig === sig) return hit.render;
    const render = buildNodeRender(n, cov, style, ir);
    this.entries.set(n.gkey, { sig, render });
    return render;
  }

  /** The render data of a node from the last get, if any. */
  peek(gkey: string): NodeRender | undefined {
    return this.entries.get(gkey)?.render;
  }

  /** Flags (256 entries) of the class codes in a node. */
  classesOf(n: LoadedNode): Uint8Array {
    let c = this.classes.get(n.gkey);
    if (!c) {
      c = classesPresent(n.points.classification);
      this.classes.set(n.gkey, c);
    }
    return c;
  }

  /** Drops the entries of nodes that are not in `live`. */
  retain(live: ReadonlySet<string>): void {
    for (const k of this.entries.keys()) if (!live.has(k)) this.entries.delete(k);
    for (const k of this.classes.keys()) if (!live.has(k)) this.classes.delete(k);
  }

  /** Points hidden under newer data, over all entries. */
  hiddenPoints(): number {
    let h = 0;
    for (const e of this.entries.values()) h += e.render.hidden;
    return h;
  }

  /** Bytes of the colour buffers that the cache holds. */
  colorBytes(): number {
    let b = 0;
    for (const e of this.entries.values()) b += e.render.data.attributes.getColor.value.byteLength;
    return b;
  }

  /** Intensity contrast (see intensityStretch) from the first large node of each project. */
  private intensityOf(n: LoadedNode): IntensityStretch {
    const hit = this.intensity.get(n.projectId);
    if (hit) return hit;
    if (n.points.count < 1000) return { lo: 0, hi: 65535, gamma: 1 };
    const r = intensityStretch(n.points.intensity, n.points.classification);
    this.intensity.set(n.projectId, r);
    return r;
  }
}
