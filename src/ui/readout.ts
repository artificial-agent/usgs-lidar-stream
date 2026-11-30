/** Text for the point or survey under the pointer. Pure. */
import { displayName } from '../catalog/displayName';
import { formatCount } from './hud';

/** One line of the readout. `title`: the first, bold line; `muted`: secondary detail. */
export interface ReadoutLine {
  readonly text: string;
  readonly kind?: 'title' | 'muted';
}

export interface PointInfo {
  readonly lng: number;
  readonly lat: number;
  /** Height in metres, as stored in the survey (3DEP: usually NAVD88, about sea level). */
  readonly z: number;
  /** Plain name of the surface type (the class). */
  readonly className: string;
  /** Survey id, as in the index. */
  readonly survey: string;
  readonly year: number | null;
}

export function formatLatLng(lng: number, lat: number): string {
  return `${Math.abs(lat).toFixed(5)} ${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lng).toFixed(5)} ${lng >= 0 ? 'E' : 'W'}`;
}

const one = (v: number): string => v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatPointInfo(p: PointInfo): ReadoutLine[] {
  return [
    { text: p.className, kind: 'title' },
    { text: `Height ${one(p.z)} m (${Math.round(p.z * 3.28084).toLocaleString('en-US')} ft)` },
    { text: displayName(p.survey, p.year) },
    { text: formatLatLng(p.lng, p.lat), kind: 'muted' },
    { text: p.survey, kind: 'muted' },
  ];
}

/** `hint`: what a click does, or null. */
export function formatProjectInfo(name: string, year: number | null, count: number, hint: string | null): ReadoutLine[] {
  const lines: ReadoutLine[] = [
    { text: displayName(name, year), kind: 'title' },
    { text: year === null ? 'Survey year not known' : `Surveyed in ${year}` },
    { text: count > 0 ? `${formatCount(count)} points` : 'Point count not known' },
    { text: name, kind: 'muted' },
  ];
  if (hint) lines.push({ text: hint, kind: 'muted' });
  return lines;
}

/** A screen rectangle, CSS pixels. */
export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * Screen position of a tooltip of size (w, h) for a pointer at (x, y) in a
 * (screenW, screenH) area: below right of the pointer, flipped to the other
 * side at an edge, and kept on screen. The tooltip also keeps `margin` pixels
 * clear of `avoid` (the settings panel), where a place next to the pointer
 * allows it. Pure.
 */
export function tooltipPosition(x: number, y: number, w: number, h: number, screenW: number, screenH: number, avoid: ScreenRect | null = null, offset = 14, margin = 8): [number, number] {
  const onScreen = (l: number, t: number): boolean => l >= margin && t >= margin && l + w <= screenW - margin && t + h <= screenH - margin;
  const clear = (l: number, t: number): boolean =>
    !avoid || l + w <= avoid.left - margin || l >= avoid.right + margin || t + h <= avoid.top - margin || t >= avoid.bottom + margin;
  // Below right, below left, above right, above left.
  for (const top of [y + offset, y - offset - h]) for (const left of [x + offset, x - offset - w]) if (onScreen(left, top) && clear(left, top)) return [left, top];
  // No such place: the old rule, with the panel edge as the screen edge when the pointer is left of the panel.
  const right = avoid && x < avoid.left ? avoid.left : screenW;
  let left = x + offset;
  if (left + w > right - margin) left = x - offset - w;
  let top = y + offset;
  if (top + h > screenH - margin) top = y - offset - h;
  return [Math.max(margin, Math.min(left, right - margin - w)), Math.max(margin, Math.min(top, screenH - margin - h))];
}
