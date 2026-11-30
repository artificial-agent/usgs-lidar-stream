import type { MapViewState } from '@deck.gl/core';

/** Application settings that are not user controls. One place, so that no magic number hides in a module. */

/** Project index, built by scripts/build-catalog.mjs and served with the app (index.html preloads it). */
export const CATALOG_PATH = 'catalog.json';
export const BASEMAP_STYLE = 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json';

/** Downtown Denver, tilted: several overlapping projects (2008 to 2020) and tall buildings. */
export const DEFAULT_VIEW: MapViewState = { longitude: -104.9945, latitude: 39.7445, zoom: 15, pitch: 55, bearing: -20 };

/** Point budget limits, millions of points. */
export const BUDGET_MIN_M = 0.5;
export const BUDGET_MAX_M = 50;

/** Decode workers: leave two cores for the main thread and the browser. */
export function workerCount(cores: number): number {
  return Math.max(2, Math.min(6, (cores || 4) - 2));
}

export const TIMING = {
  /** Most frequent view push to the engine during a pan. */
  viewThrottleMs: 120,
  /** URL update after the camera stops. */
  hashDebounceMs: 300,
  /** Ground reference (z shift) update interval. */
  zShiftIntervalMs: 500,
  /** Elevation colour range update interval (a uniform: cheap). */
  zRangeIntervalMs: 500,
  /** Trajectory drape and costmap height grid update interval. */
  drapeIntervalMs: 1000,
  /** HUD and status refresh interval. */
  statusIntervalMs: 1000,
} as const;

/** Acquisition years for the footprint colour ramp. */
export const YEAR_RANGE: readonly [number, number] = [2006, 2025];

/** Elevation colour range: these quantiles of the points near the view centre. */
export const Z_QUANTILES: readonly [number, number] = [0.02, 0.98];
