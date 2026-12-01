import { displayName } from '../catalog/displayName';
import { lutGradient, type ColorLut } from '../color/colormap';
import { classInfo, INTENSITY_FLOOR, PROJECT_PALETTE, type ClassScheme, type ColorMode } from '../color/modes';
import { YEAR_RANGE } from '../config';
import { el, ramp, swatch } from './dom';

export interface LegendProject {
  readonly id: number;
  readonly name: string;
  readonly year: number | null;
}

/** How many of the shown surveys have photo colours. */
export type RgbCoverage = 'all' | 'some' | 'none';

/** One row of the surface-type legend: a name, the class codes with that name, and the colour of the first code. */
export interface LegendClass {
  readonly codes: readonly number[];
  readonly name: string;
  readonly rgb: readonly [number, number, number];
}

/** Names of the classes without a name of their own: "Other", "Other (set by the survey)". */
const isOther = (name: string): boolean => name === 'Other' || name.startsWith('Other ');

/**
 * The rows of the surface-type legend, from the class codes that show in
 * each class scheme (flags[code] = 1). In code order, one row per name: two
 * codes with the same name (class 10 in older surveys and class 20 in newer
 * ones) share a row. All "Other" classes share one row at the end, named
 * "Other" when their names differ. Pure.
 */
export function legendClasses(shown: ReadonlyMap<ClassScheme, Uint8Array>): LegendClass[] {
  const rows: { codes: number[]; name: string; rgb: readonly [number, number, number] }[] = [];
  const byName = new Map<string, (typeof rows)[number]>();
  let other: (typeof rows)[number] | null = null;
  for (let k = 0; k < 256; k++) {
    for (const [scheme, flags] of shown) {
      if (!flags[k]) continue;
      const info = classInfo(k, scheme);
      if (isOther(info.name)) {
        if (!other) other = { codes: [], name: info.name, rgb: info.rgb };
        else if (other.name !== info.name) other.name = 'Other';
        if (!other.codes.includes(k)) other.codes.push(k);
        continue;
      }
      let row = byName.get(info.name);
      if (!row) {
        row = { codes: [], name: info.name, rgb: info.rgb };
        byName.set(info.name, row);
        rows.push(row);
      }
      if (!row.codes.includes(k)) row.codes.push(k);
    }
  }
  return other ? [...rows, other] : rows;
}

export interface LegendInput {
  readonly mode: ColorMode;
  /** True below the streaming zoom: the map shows footprints, not points. */
  readonly overview: boolean;
  readonly footprints: boolean;
  readonly zRange: readonly [number, number] | null;
  readonly projects: readonly LegendProject[];
  /** The legend rows of the classes in the shown points (after the class filter); see legendClasses. */
  readonly classes: readonly LegendClass[] | null;
  readonly rgb: RgbCoverage;
  readonly elevationLut: ColorLut;
  readonly yearLut: ColorLut;
}

/** A key that changes when the legend content changes, so the DOM is rebuilt only then. */
export function legendKey(i: LegendInput): string {
  const cls = i.classes ? i.classes.map((c) => `${c.codes.join('+')}:${c.name}`).join(',') : '';
  return [
    i.mode,
    i.overview,
    i.footprints,
    i.zRange?.map((v) => v.toFixed(0)).join() ?? '',
    i.projects.map((p) => p.id).join(),
    cls,
    i.rgb,
  ].join('|');
}

// `|| 0` turns -0 into 0, so a value just below zero reads `0 m`, not `-0 m`.
const int = (v: number): string => (Math.round(v) || 0).toLocaleString('en-US');
/** A height in metres and feet: `1,609 m (5,280 ft)`. */
// A height that rounds to 0 m reads `0 m (0 ft)`, not `0 m (-1 ft)`.
export const heightText = (m: number): string => (Math.round(m) === 0 ? '0 m (0 ft)' : `${int(m)} m (${int(m * 3.28084)} ft)`);

/** Rebuilds the legend. */
export function renderLegend(root: HTMLElement, i: LegendInput): void {
  root.replaceChildren(...legendContent(i));
}

/** The height ramp; "low" and "high" before the first points arrive. */
function heightRamp(i: LegendInput): HTMLElement[] {
  return ramp(lutGradient(i.elevationLut), i.zRange ? heightText(i.zRange[0]) : 'low', '', i.zRange ? heightText(i.zRange[1]) : 'high');
}

function legendContent(i: LegendInput): HTMLElement[] {
  if (i.overview) {
    if (!i.footprints) return [el('div', 'hint', 'Zoom in to see the points.')];
    return [
      el('div', 'title', 'Survey outlines: year of the survey'),
      ...ramp(lutGradient(i.yearLut), String(YEAR_RANGE[0]), '', `${YEAR_RANGE[1]}`),
      el('div', 'hint', 'Gray: year not known.'),
    ];
  }
  switch (i.mode) {
    case 'elevation':
      return [el('div', 'title', 'Height above sea level'), ...heightRamp(i)];
    case 'rgb':
      if (i.rgb === 'all')
        return [el('div', 'title', 'Photo color'), el('div', 'hint', 'Colors from aerial photos taken with the survey.')];
      return [
        el('div', 'title', 'Photo color'),
        el(
          'div',
          'hint',
          i.rgb === 'some' ? 'Surveys without photo colors show height:' : 'No survey here has photo colors. Showing height:',
        ),
        ...heightRamp(i),
      ];
    case 'classification': {
      const shown = i.classes ?? [];
      if (shown.length === 0) return [el('div', 'hint', 'No points shown.')];
      return [
        el('div', 'title', 'Surface types in view'),
        ...shown.map((c) => {
          const row = el('div', 'cls');
          row.title = `${c.codes.length > 1 ? 'Classes' : 'Class'} ${c.codes.join(', ')}`;
          row.append(swatch(`rgb(${c.rgb.join(',')})`), el('span', 'name', c.name));
          return row;
        }),
      ];
    }
    case 'project': {
      if (i.projects.length === 0) return [el('div', 'hint', 'No survey in view.')];
      return [
        el('div', 'title', 'Surveys in view, newest first'),
        ...i.projects.map((p) => {
          const row = el('div', 'cls');
          row.title = p.name;
          row.append(
            swatch(`rgb(${PROJECT_PALETTE[p.id % PROJECT_PALETTE.length]!.join(',')})`),
            el('span', 'name', displayName(p.name, p.year)),
          );
          return row;
        }),
      ];
    }
    case 'intensity': {
      const g = `rgb(${INTENSITY_FLOOR},${INTENSITY_FLOOR},${INTENSITY_FLOOR})`;
      return [
        el('div', 'title', 'Laser brightness'),
        ...ramp(`linear-gradient(90deg,${g},#fff)`, 'dark', '', 'bright'),
        el('div', 'hint', 'Contrast set for each survey.'),
      ];
    }
  }
}

/** Legend of the cost map: the magma ramp over its value range, with the values as secondary text. */
export function renderCostLegend(root: HTMLElement, lut: ColorLut | null, range: readonly [number, number] | null): void {
  if (!lut || !range) {
    root.replaceChildren();
    return;
  }
  const values = el('div', 'hint', `Values ${range[0].toPrecision(3)} to ${range[1].toPrecision(3)}`);
  root.replaceChildren(el('div', 'title', 'Cost map'), ...ramp(lutGradient(lut), 'low', '', 'high'), values);
}
