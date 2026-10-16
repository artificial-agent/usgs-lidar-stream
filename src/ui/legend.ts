import { lutGradient, type ColorLut } from '../color/colormap';
import { ASPRS_CLASSES, PROJECT_PALETTE, type ColorMode } from '../color/modes';
import { YEAR_RANGE } from '../config';
import { el, ramp, swatch } from './dom';

export interface LegendProject {
  readonly id: number;
  readonly name: string;
  readonly year: number | null;
}

export interface LegendInput {
  readonly mode: ColorMode;
  /** True below the streaming zoom: the map shows footprints, not points. */
  readonly overview: boolean;
  readonly footprints: boolean;
  readonly zRange: readonly [number, number] | null;
  readonly projects: readonly LegendProject[];
  /** 256 flags: class codes present in the shown points (after the class filter). */
  readonly classes: Uint8Array | null;
  readonly elevationLut: ColorLut;
}

/** A key that changes when the legend content changes, so the DOM is rebuilt only then. */
export function legendKey(i: LegendInput): string {
  const cls = i.classes ? Array.from(i.classes.keys()).filter((c) => i.classes![c]).join(',') : '';
  return [i.mode, i.overview, i.footprints, i.zRange?.map((v) => v.toFixed(0)).join() ?? '', i.projects.map((p) => p.id).join(), cls].join('|');
}

const m = (v: number): string => `${v.toFixed(0)} m`;

/** Rebuilds the legend. */
export function renderLegend(root: HTMLElement, i: LegendInput): void {
  root.replaceChildren(...legendContent(i));
}

function legendContent(i: LegendInput): HTMLElement[] {
  if (i.overview) {
    if (!i.footprints) return [el('div', 'hint', 'Zoom in to load points.')];
    return [
      el('div', 'title', 'Project outline: year of acquisition'),
      ...ramp(lutGradient(i.elevationLut), String(YEAR_RANGE[0]), '', `${YEAR_RANGE[1]}`),
      el('div', 'hint', 'Grey: year not known.'),
    ];
  }
  switch (i.mode) {
    case 'elevation':
    case 'rgb': {
      const out: HTMLElement[] = [el('div', 'title', 'Elevation near the view centre')];
      if (i.zRange) out.push(...ramp(lutGradient(i.elevationLut), m(i.zRange[0]), '', m(i.zRange[1])));
      else out.push(el('div', 'hint', 'No points near the view centre.'));
      if (i.mode === 'rgb') out.push(el('div', 'hint', 'Projects without colour use elevation.'));
      return out;
    }
    case 'classification': {
      const shown = ASPRS_CLASSES.filter((c) => i.classes?.[c.code]);
      if (shown.length === 0) return [el('div', 'hint', 'No points shown.')];
      return [
        el('div', 'title', 'Classes in view'),
        ...shown.map((c) => {
          const row = el('div', 'cls');
          row.append(swatch(`rgb(${c.rgb.join(',')})`), el('span', '', `${c.code} ${c.name}`));
          return row;
        }),
      ];
    }
    case 'project': {
      if (i.projects.length === 0) return [el('div', 'hint', 'No project in view.')];
      return [
        el('div', 'title', 'Projects in view, newest first'),
        ...i.projects.map((p) => {
          const row = el('div', 'cls');
          row.title = p.name;
          row.append(swatch(`rgb(${PROJECT_PALETTE[p.id % PROJECT_PALETTE.length]!.join(',')})`), el('span', 'name', `${p.name} (${p.year ?? 'n/a'})`));
          return row;
        }),
      ];
    }
    case 'intensity':
      return [el('div', 'title', 'Return intensity'), ...ramp('linear-gradient(90deg,#000,#fff)', 'low', '2-98 % per project', 'high')];
  }
}

/** Legend of the costmap: the magma ramp over its 2-98 % value range. */
export function renderCostLegend(root: HTMLElement, lut: ColorLut | null, range: readonly [number, number] | null): void {
  if (!lut || !range) {
    root.replaceChildren();
    return;
  }
  root.replaceChildren(el('div', 'title', 'Cost'), ...ramp(lutGradient(lut), range[0].toPrecision(3), '', range[1].toPrecision(3)));
}
