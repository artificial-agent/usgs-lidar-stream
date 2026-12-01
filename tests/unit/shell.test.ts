import { describe, expect, it } from 'vitest';
import { BUDGET_MAX_M, BUDGET_MIN_M } from '../../src/config';
import { DEFAULT_ENGINE_OPTIONS } from '../../src/engine/engine';
import { lngLatToMercator } from '../../src/geo/mercator';
import type { Bbox } from '../../src/geo/polygon';
import {
  DEFAULT_SETTINGS,
  detailLabel,
  detailSliderValue,
  DETAIL_RANGE,
  HINT_COARSE,
  HINT_FINE,
  pointerHint,
  rangeFill,
  readBudgetInput,
  targetPxFromSlider,
} from '../../src/ui/controls';
import { INTRO_PLACES, INTRO_SEEN_KEY, introHelp, introSeen, rememberIntroSeen } from '../../src/ui/intro';
import { FLAT_PITCH, isFlat, stepZoom, ZOOM_LIMITS } from '../../src/ui/mapControls';
import { boxOfCorners, noLinesMessage, outsideAllSurveys, outsideMessage, overlayErrorMessage } from '../../src/ui/overlayMessages';

/** A Storage stand-in backed by a Map. */
function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}
const throwing = (): never => {
  throw new DOMException('blocked', 'SecurityError');
};

describe('intro card', () => {
  it('shows until the user closes it once', () => {
    const s = memoryStorage();
    expect(introSeen(() => s)).toBe(false);
    rememberIntroSeen(() => s);
    expect(s.data.get(INTRO_SEEN_KEY)).toBe('1');
    expect(introSeen(() => s)).toBe(true);
  });
  it('works when the storage throws', () => {
    expect(introSeen(throwing)).toBe(false);
    expect(() => rememberIntroSeen(throwing)).not.toThrow();
    const full = { getItem: throwing, setItem: throwing };
    expect(introSeen(() => full)).toBe(false);
    expect(() => rememberIntroSeen(() => full)).not.toThrow();
  });
  it('offers four places in the streaming zoom range', () => {
    expect(INTRO_PLACES).toHaveLength(4);
    for (const p of INTRO_PLACES) {
      expect(p.name).not.toBe('');
      expect(Math.abs(p.view.longitude)).toBeLessThanOrEqual(180);
      expect(Math.abs(p.view.latitude)).toBeLessThanOrEqual(85);
      expect(p.view.zoom).toBeGreaterThanOrEqual(DEFAULT_ENGINE_OPTIONS.minZoom);
      expect(p.view.zoom).toBeLessThanOrEqual(ZOOM_LIMITS.max);
    }
  });
  it('explains the controls for the pointer type', () => {
    expect(introHelp(false)).toContain('arrow keys');
    expect(introHelp(true)).toContain('Pinch');
  });
});

describe('panel controls', () => {
  it('shows more detail on the right of the Detail slider', () => {
    // The engine option is a point spacing: smaller is more detail.
    expect(detailSliderValue(DETAIL_RANGE.min)).toBe(DETAIL_RANGE.max);
    expect(detailSliderValue(DETAIL_RANGE.max)).toBe(DETAIL_RANGE.min);
    for (const t of [1, 2, 3.5, 8]) expect(targetPxFromSlider(detailSliderValue(t))).toBe(t);
    expect(detailLabel(DEFAULT_SETTINGS.targetPx)).toBe('High');
    expect(detailLabel(1)).toBe('Highest');
    expect(detailLabel(8)).toBe('Lowest');
  });
  it('explains a clamped Max points value', () => {
    expect(readBudgetInput('7')).toEqual({ millions: 7, note: '' });
    expect(readBudgetInput('1000')).toEqual({ millions: BUDGET_MAX_M, note: `The maximum is ${BUDGET_MAX_M} million.` });
    expect(readBudgetInput('0.1')).toEqual({ millions: BUDGET_MIN_M, note: `The minimum is ${BUDGET_MIN_M} million.` });
    for (const bad of ['', '  ', '0', '-2', 'abc']) expect(readBudgetInput(bad).millions).toBeNull();
    expect(readBudgetInput('').note).toContain('Enter a number');
  });
  it('gives help for mouse and for touch', () => {
    expect(pointerHint(false)).toBe(HINT_FINE);
    expect(pointerHint(true)).toBe(HINT_COARSE);
    expect(HINT_COARSE).toContain('Pinch');
  });
  it('fills the slider track up to the thumb', () => {
    expect(rangeFill(1, 1, 8)).toBe('0.0%');
    expect(rangeFill(8, 1, 8)).toBe('100.0%');
    expect(rangeFill(0.55, 0, 1)).toBe('55.0%');
    expect(rangeFill(5, 1, 1)).toBe('0.0%');
  });
});

describe('map controls', () => {
  it('steps the zoom by whole levels inside the limits', () => {
    expect(stepZoom(12.4, 1)).toBe(13);
    expect(stepZoom(12.6, -1)).toBe(12);
    expect(stepZoom(ZOOM_LIMITS.max, 1)).toBe(ZOOM_LIMITS.max);
    expect(stepZoom(ZOOM_LIMITS.min, -1)).toBe(ZOOM_LIMITS.min);
  });
  it('knows a top-down view', () => {
    expect(isFlat({ pitch: 0 })).toBe(true);
    expect(isFlat({ pitch: FLAT_PITCH })).toBe(true);
    expect(isFlat({ pitch: 45 })).toBe(false);
    expect(isFlat({})).toBe(true);
  });
});

describe('overlay messages', () => {
  it('names the file and the problem in plain words', () => {
    expect(overlayErrorMessage('trajectory', 'track.geojson', new SyntaxError("Expected property name or '}' in JSON at position 1"))).toBe(
      'Could not read track.geojson: it is not a valid GeoJSON, KML or GPX file.',
    );
    expect(overlayErrorMessage('costmap', 'fake.tif', new Error('Invalid byte order value.'))).toBe(
      'Could not read fake.tif: it is not a valid GeoTIFF file.',
    );
    expect(overlayErrorMessage('costmap', 'a.tif', new Error('a.tif: EPSG:2232 is not supported; reproject'))).toContain(
      'map projection is not supported',
    );
    expect(overlayErrorMessage('costmap', 'a.tif', new Error('a.tif: raster has no valid cells'))).toContain('no valid values');
    expect(noLinesMessage('points.geojson')).toContain('points.geojson');
    for (const m of [
      overlayErrorMessage('costmap', 'a.tif', new Error('a.tif: EPSG:2232 is not supported')),
      outsideMessage('costmap', 'a.tif'),
    ])
      expect(m).not.toMatch(/EPSG/);
  });
  it('finds overlays outside all surveys', () => {
    const box = (w: number, s: number, e: number, n: number): Bbox =>
      [...lngLatToMercator(w, s), ...lngLatToMercator(e, n)] as unknown as Bbox;
    const surveys = [box(-105.3, 39.2, -105.1, 39.4)];
    expect(outsideAllSurveys([-105.25, 39.25, -105.2, 39.3], surveys)).toBe(false);
    expect(outsideAllSurveys([-105.35, 39.1, -105.25, 39.25], surveys)).toBe(false);
    expect(outsideAllSurveys([2.3, 48.8, 2.4, 48.9], surveys)).toBe(true);
    expect(outsideAllSurveys([2.3, 48.8, 2.4, 48.9], [])).toBe(true);
    expect(outsideMessage('trajectory', 'paris.geojson')).toBe('No LiDAR survey covers paris.geojson. The track shows on flat ground.');
  });
  it('boxes raster corners', () => {
    expect(
      boxOfCorners([
        [-105, 39],
        [-105, 40],
        [-104, 40],
        [-104, 39],
      ]),
    ).toEqual([-105, 39, -104, 40]);
  });
});
