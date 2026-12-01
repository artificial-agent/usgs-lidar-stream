import type { MapViewState } from '@deck.gl/core';
import type { ColorMode } from '../color/modes';
import { BUDGET_MAX_M, BUDGET_MIN_M } from '../config';

/** View state from the URL hash: #lng,lat,zoom[,pitch[,bearing]]. Pure. */
export function parseHash(hash: string): MapViewState | null {
  const v = hash.replace(/^#/, '').split(',').map(Number);
  if (v.length < 3 || v.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
  const [lng, lat, zoom] = v as [number, number, number];
  if (Math.abs(lng) > 180 || Math.abs(lat) > 85 || zoom < 0 || zoom > 22) return null;
  return {
    longitude: lng,
    latitude: lat,
    zoom,
    pitch: Number.isFinite(v[3]) ? Math.max(0, Math.min(85, v[3]!)) : 0,
    bearing: Number.isFinite(v[4]) ? v[4]! : 0,
  };
}

export function formatHash(vs: MapViewState): string {
  return `#${vs.longitude.toFixed(5)},${vs.latitude.toFixed(5)},${vs.zoom.toFixed(2)},${(vs.pitch ?? 0).toFixed(0)},${(vs.bearing ?? 0).toFixed(0)}`;
}

/** Point budget (points) from the query string (`?budget=N`, millions), clamped; null when absent or invalid. */
export function parseBudget(search: string): number | null {
  const raw = new URLSearchParams(search).get('budget');
  if (raw === null) return null;
  const m = Number(raw);
  if (!Number.isFinite(m) || m <= 0) return null;
  return clampBudget(m) * 1e6;
}

/** Budget in millions, inside the allowed range. */
export function clampBudget(millions: number): number {
  return Math.max(BUDGET_MIN_M, Math.min(BUDGET_MAX_M, millions));
}

/**
 * The query string with `budget` (millions) for a point budget that differs from
 * the default, and without it for the default. Other parameters stay. Pure.
 */
export function withBudget(search: string, budget: number, defaultBudget: number): string {
  const q = new URLSearchParams(search);
  if (budget === defaultBudget) q.delete('budget');
  else q.set('budget', String(+(budget / 1e6).toFixed(2)));
  const text = q.toString().replace(/=(?=&|$)/g, '');
  return text ? `?${text}` : '';
}

/** True when the query string asks for the developer HUD (`?debug`). */
export function hasDebug(search: string): boolean {
  return new URLSearchParams(search).has('debug');
}

// --- View settings in the query string ---------------------------------------

/** The settings that a shared link keeps: what the map shows, not the quality controls. */
export interface UrlSettings {
  colorMode: ColorMode;
  shading: boolean;
  groundOnly: boolean;
  hideNoise: boolean;
  footprints: boolean;
}

/** Colour mode names in the URL: the words of the UI, so that a link reads well. */
const MODE_PARAM: Readonly<Record<ColorMode, string>> = {
  elevation: 'height',
  classification: 'surface',
  intensity: 'brightness',
  rgb: 'photo',
  project: 'survey',
};

const FLAG_PARAM: Readonly<Record<Exclude<keyof UrlSettings, 'colorMode'>, string>> = {
  shading: 'shading',
  groundOnly: 'bareground',
  hideNoise: 'hidestray',
  footprints: 'outlines',
};

function parseFlag(v: string | null): boolean | null {
  if (v === null) return null;
  if (/^(1|true|on|yes)$/i.test(v)) return true;
  if (/^(0|false|off|no)$/i.test(v)) return false;
  return null;
}

/** The view settings in a query string; absent or invalid values are left out. Pure. */
export function parseUrlSettings(search: string): Partial<UrlSettings> {
  const q = new URLSearchParams(search);
  const out: Partial<UrlSettings> = {};
  const color = q.get('color')?.toLowerCase();
  for (const [mode, param] of Object.entries(MODE_PARAM) as [ColorMode, string][]) {
    // The internal name works too (`classification`), for links from older versions.
    if (color === param || color === mode) out.colorMode = mode;
  }
  for (const [key, param] of Object.entries(FLAG_PARAM) as [keyof typeof FLAG_PARAM, string][]) {
    const f = parseFlag(q.get(param));
    if (f !== null) out[key] = f;
  }
  return out;
}

/**
 * The query string with the view settings that differ from `defaults`; other
 * parameters (`budget`, `debug`) stay. '' when nothing is left. Pure.
 */
export function formatSearch(search: string, s: UrlSettings, defaults: UrlSettings): string {
  const q = new URLSearchParams(search);
  q.delete('color');
  for (const p of Object.values(FLAG_PARAM)) q.delete(p);
  if (s.colorMode !== defaults.colorMode) q.set('color', MODE_PARAM[s.colorMode]);
  for (const [key, param] of Object.entries(FLAG_PARAM) as [keyof typeof FLAG_PARAM, string][]) {
    if (s[key] !== defaults[key]) q.set(param, s[key] ? '1' : '0');
  }
  // A bare flag such as `debug` stays bare.
  const text = q.toString().replace(/=(?=&|$)/g, '');
  return text ? `?${text}` : '';
}
