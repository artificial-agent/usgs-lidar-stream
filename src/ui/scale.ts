import { EARTH_RADIUS } from '../geo/mercator';

/** Ground metres per screen pixel at a latitude and zoom (deck.gl: 512 px per world at zoom 0). Pure. */
export function metersPerPixel(latDeg: number, zoom: number): number {
  return ((2 * Math.PI * EARTH_RADIUS) / (512 * 2 ** zoom)) * Math.cos((latDeg * Math.PI) / 180);
}

export interface ScaleBar {
  readonly px: number;
  readonly label: string;
}

/** The longest 1, 2 or 5 x 10^n metre bar that fits in `maxPx`. Pure. */
export function scaleBar(mpp: number, maxPx: number): ScaleBar {
  const maxM = mpp * maxPx;
  if (!(maxM > 0) || !Number.isFinite(maxM)) return { px: 0, label: '' };
  const p = 10 ** Math.floor(Math.log10(maxM));
  const m = [5, 2, 1].map((k) => k * p).find((v) => v <= maxM) ?? p;
  return { px: m / mpp, label: m >= 1000 ? `${m / 1000} km` : m >= 1 ? `${m} m` : `${(m * 100).toFixed(0)} cm` };
}
