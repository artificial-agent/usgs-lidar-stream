import type { MapViewState } from '@deck.gl/core';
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

/** True when the query string asks for the developer HUD (`?debug`). */
export function hasDebug(search: string): boolean {
  return new URLSearchParams(search).has('debug');
}
