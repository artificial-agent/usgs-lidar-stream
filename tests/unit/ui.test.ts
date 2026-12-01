import { describe, expect, it } from 'vitest';
import { labelPolicy, placeLabels } from '../../src/render/labels';
import { formatCount, statusAnnouncement, viewStatus, type StatusInput } from '../../src/ui/hud';
import type { ClassScheme } from '../../src/color/modes';
import { heightText, legendClasses } from '../../src/ui/legend';
import { viewNotice, type NoticeInput } from '../../src/ui/notice';
import { formatLatLng, formatPointInfo, formatProjectInfo, tooltipPosition } from '../../src/ui/readout';
import { metersPerPixel, scaleBar } from '../../src/ui/scale';
import {
  clampBudget,
  formatHash,
  formatSearch,
  hasDebug,
  parseBudget,
  parseHash,
  parseUrlSettings,
  withBudget,
  type UrlSettings,
} from '../../src/ui/url';

describe('URL state', () => {
  it('round-trips the camera through the hash', () => {
    const vs = parseHash(formatHash({ longitude: -104.99, latitude: 39.74, zoom: 13, pitch: 45, bearing: -20 }));
    expect(vs).toEqual({ longitude: -104.99, latitude: 39.74, zoom: 13, pitch: 45, bearing: -20 });
  });
  it('rejects invalid hashes and clamps the pitch', () => {
    expect(parseHash('#a,b,c')).toBeNull();
    expect(parseHash('#1,2')).toBeNull();
    expect(parseHash('#200,0,5')).toBeNull();
    expect(parseHash('#0,0,5,120')!.pitch).toBe(85);
  });
  it('clamps the point budget', () => {
    expect(parseBudget('?budget=2')).toBe(2e6);
    expect(parseBudget('?budget=1e9')).toBe(50e6);
    expect(parseBudget('?budget=0.01')).toBe(0.5e6);
    expect(parseBudget('?budget=-3')).toBeNull();
    expect(parseBudget('?budget=x')).toBeNull();
    expect(parseBudget('')).toBeNull();
    expect(clampBudget(7)).toBe(7);
  });
  it('detects the debug flag', () => {
    expect(hasDebug('?debug')).toBe(true);
    expect(hasDebug('?budget=1&debug=1')).toBe(true);
    expect(hasDebug('?budget=1')).toBe(false);
  });
});

describe('view settings in the URL', () => {
  const defaults: UrlSettings = { colorMode: 'elevation', shading: true, groundOnly: false, hideNoise: true, footprints: true };
  it('reads the colour mode by its UI word or its internal name, and the switches', () => {
    expect(parseUrlSettings('?color=surface&shading=0&bareground=1&hidestray=off&outlines=false')).toEqual({
      colorMode: 'classification',
      shading: false,
      groundOnly: true,
      hideNoise: false,
      footprints: false,
    });
    expect(parseUrlSettings('?color=intensity')).toEqual({ colorMode: 'intensity' });
    expect(parseUrlSettings('?color=PHOTO')).toEqual({ colorMode: 'rgb' });
  });
  it('ignores what it does not know', () => {
    expect(parseUrlSettings('?color=plaid&shading=maybe&budget=2')).toEqual({});
    expect(parseUrlSettings('')).toEqual({});
  });
  it('writes only the settings that differ from the defaults and keeps other parameters', () => {
    expect(formatSearch('', defaults, defaults)).toBe('');
    // Max points: written when it differs from the default, removed when it is the default again.
    expect(withBudget('?budget=5&debug', 20e6, 5e6)).toBe('?budget=20&debug');
    expect(withBudget('?budget=20&color=survey', 5e6, 5e6)).toBe('?color=survey');
    expect(withBudget('', 2.5e6, 5e6)).toBe('?budget=2.5');
    expect(formatSearch('?budget=2&debug', { ...defaults, colorMode: 'project', shading: false }, defaults)).toBe(
      '?budget=2&debug&color=survey&shading=0',
    );
    expect(formatSearch('?color=survey&shading=0', defaults, defaults)).toBe('');
  });
  it('round-trips all settings', () => {
    const s: UrlSettings = { colorMode: 'rgb', shading: false, groundOnly: true, hideNoise: false, footprints: false };
    expect(parseUrlSettings(formatSearch('', s, defaults))).toEqual(s);
  });
});

describe('scale bar', () => {
  it('uses 1, 2, 5 steps that fit', () => {
    expect(scaleBar(1, 100)).toEqual({ px: 100, label: '100 m' });
    expect(scaleBar(1, 90)).toEqual({ px: 50, label: '50 m' });
    expect(scaleBar(10, 120)).toEqual({ px: 100, label: '1 km' });
    expect(scaleBar(0.01, 90)).toEqual({ px: 50, label: '50 cm' });
    expect(scaleBar(0, 100).px).toBe(0);
  });
  it('knows the ground resolution', () => {
    // Equator, zoom 0: one 512 px world.
    expect(metersPerPixel(0, 0)).toBeCloseTo(40075016.686 / 512, 1);
    expect(metersPerPixel(60, 1)).toBeCloseTo(40075016.686 / 512 / 4, 1);
  });
});

describe('view notice', () => {
  const base: NoticeInput = {
    catalog: { status: 'ready' },
    zoom: 12,
    minZoom: 9,
    activeProjects: 2,
    pointsRendered: 10,
    retryPending: 0,
    inFlight: 0,
    footprints: true,
  };
  it('explains each empty state and offers the next step', () => {
    expect(viewNotice({ ...base, catalog: { status: 'loading' } })).toEqual({
      text: 'Loading the list of surveys…',
      action: null,
      detail: '',
    });
    expect(viewNotice({ ...base, catalog: { status: 'failed', message: 'HTTP 503' } })).toEqual({
      text: 'The list of surveys did not load. Check the connection.',
      action: 'retry',
      detail: 'HTTP 503',
    });
    expect(viewNotice({ ...base, zoom: 5 })).toMatchObject({
      text: 'Zoom in to see the 3D points. Each outline is one survey.',
      action: 'zoom-in',
    });
    expect(viewNotice({ ...base, zoom: 5, footprints: false })!.text).toBe('Zoom in to see the 3D points.');
    expect(viewNotice({ ...base, activeProjects: 0 })).toMatchObject({
      text: 'No laser scan survey covers this place.',
      action: 'nearest',
    });
    expect(viewNotice({ ...base, pointsRendered: 0, retryPending: 3 })!.text).toContain('tries again');
    expect(viewNotice(base)).toBeNull();
  });
  it('uses no technical words', () => {
    const texts = [
      viewNotice({ ...base, catalog: { status: 'loading' } }),
      viewNotice({ ...base, catalog: { status: 'failed', message: 'x' } }),
      viewNotice({ ...base, zoom: 5 }),
      viewNotice({ ...base, activeProjects: 0 }),
      viewNotice({ ...base, pointsRendered: 0, retryPending: 3 }),
    ].map((n) => n!.text);
    for (const t of texts) expect(t).not.toMatch(/project|index|tile|3DEP|LiDAR|EPT/i);
  });
});

describe('readout', () => {
  it('formats a point in plain words: height above sea level first, no raw survey id', () => {
    expect(formatLatLng(-104.99, 39.74)).toBe('39.74000 N, 104.99000 W');
    expect(formatPointInfo({ lng: -105, lat: 39, z: 1609.3, className: 'Building', survey: 'CO_Denver_2008', year: 2008 })).toEqual([
      { text: 'Height above sea level: 1,609.3 m (5,280 ft)', kind: 'title' },
      { text: 'Building' },
      { text: 'CO Denver, 2008' },
      { text: '39.00000 N, 105.00000 W', kind: 'muted' },
    ]);
    // Just below sea level: no minus sign on a rounded zero.
    expect(formatPointInfo({ lng: 0, lat: 0, z: -0.04, className: 'Water', survey: 'X', year: null })[0]!.text).toBe(
      'Height above sea level: 0.0 m (0 ft)',
    );
  });
  it('formats a survey with its point count in words, without the raw survey id', () => {
    const lines = formatProjectInfo('USGS_LPC_CO_SoPlatteRiver_Lot5_2013_LAS_2015', 2013, 33_711_288_742, 'Click to go there.');
    expect(lines.map((l) => l.text)).toEqual([
      'CO South Platte River Lot 5, 2013',
      'Surveyed in 2013',
      '33.7 billion points',
      'Click to go there.',
    ]);
    expect(formatProjectInfo('CO_X_2010', 2010, 829_412, null)[2]!.text).toBe('829,000 points');
    expect(formatProjectInfo('CO_X', null, 0, null).map((l) => l.text)).toEqual(['CO X', 'Survey year not known', 'Point count not known']);
  });
  it('places the tooltip next to the pointer and flips it at the screen edges', () => {
    expect(tooltipPosition(100, 100, 200, 80, 1280, 800)).toEqual([114, 114]);
    // Near the right and bottom edges: left of and above the pointer.
    expect(tooltipPosition(1200, 760, 200, 80, 1280, 800)).toEqual([986, 666]);
    // Never off screen.
    expect(tooltipPosition(5, 5, 400, 80, 300, 800)[0]).toBe(8);
  });
  it('keeps the tooltip clear of the settings panel', () => {
    // The desktop panel: 280 px wide at the top right of a 1280 x 800 screen.
    const panel = { left: 992, top: 8, right: 1272, bottom: 534 };
    const overlaps = ([l, t]: [number, number], w: number, h: number): boolean =>
      l < panel.right && l + w > panel.left && t < panel.bottom && t + h > panel.top;
    // Far from the panel: the usual place, below right of the pointer.
    expect(tooltipPosition(100, 100, 200, 80, 1280, 800, panel)).toEqual([114, 114]);
    // Left of the panel: the tooltip flips to the left of the pointer.
    expect(tooltipPosition(900, 300, 200, 80, 1280, 800, panel)).toEqual([686, 314]);
    // Near the top left corner of the panel.
    expect(overlaps(tooltipPosition(980, 20, 200, 80, 1280, 800, panel), 200, 80)).toBe(false);
    // Below the panel: below the pointer, clear of the panel bottom.
    const below = tooltipPosition(1100, 545, 200, 80, 1280, 800, panel);
    expect(overlaps(below, 200, 80)).toBe(false);
    expect(below[1]).toBeGreaterThanOrEqual(panel.bottom + 8);
    // A phone: the tooltip is too wide for a place beside the pointer. It goes above the pointer, clear of the open sheet.
    const sheet = { left: 0, top: 345, right: 390, bottom: 844 };
    const [pl, pt] = tooltipPosition(195, 300, 320, 80, 390, 844, sheet);
    expect(pt + 80).toBeLessThanOrEqual(sheet.top - 8);
    expect(pt + 80).toBeLessThanOrEqual(300 - 14);
    expect(pl).toBeGreaterThanOrEqual(8);
    expect(pl + 320).toBeLessThanOrEqual(390 - 8);
    // A tooltip that fits nowhere else: the panel edge counts as the screen edge.
    const wide = tooltipPosition(500, 300, 600, 80, 1280, 800, panel);
    expect(wide[0] + 600).toBeLessThanOrEqual(panel.left - 8);
  });
});

describe('counts and heights', () => {
  it('formats counts in plain words', () => {
    expect(formatCount(4_224_285_688)).toBe('4.2 billion');
    expect(formatCount(5_000_000)).toBe('5.0 million');
    expect(formatCount(829_412)).toBe('829,000');
    expect(formatCount(27_926)).toBe('27,900');
    expect(formatCount(1_234)).toBe('1,230');
    expect(formatCount(500)).toBe('500');
  });
  it('gives heights in metres and feet', () => {
    expect(heightText(1588.4)).toBe('1,588 m (5,211 ft)');
    // Sea level: no minus sign on a rounded zero.
    expect(heightText(-0.3)).toBe('0 m (0 ft)');
    expect(heightText(-0.1)).toBe('0 m (0 ft)');
  });
});

describe('surface type legend', () => {
  const flags = (...codes: number[]): Uint8Array => {
    const f = new Uint8Array(256);
    for (const c of codes) f[c] = 1;
    return f;
  };
  it('lists each name once over all class codes and surveys, and one "Other" row last', () => {
    // An older survey (class 10: ground near water edges, class 17: its own class) and a newer one (class 20).
    const shown = new Map<ClassScheme, Uint8Array>([
      ['usgs-2012', flags(2, 6, 10, 17, 64)],
      ['asprs', flags(2, 6, 20, 64)],
    ]);
    expect(legendClasses(shown).map((r) => [r.name, r.codes])).toEqual([
      ['Ground', [2]],
      ['Building', [6]],
      ['Ground near water edges', [10, 20]],
      ['Other', [17, 64]],
    ]);
  });
  it('keeps the name of a single "Other" class, and the colour of the first code of a row', () => {
    const rows = legendClasses(new Map<ClassScheme, Uint8Array>([['usgs-2012', flags(10, 17)]]));
    expect(rows.map((r) => r.name)).toEqual(['Ground near water edges', 'Other (set by the survey)']);
    expect(rows[0]!.rgb).toEqual([120, 90, 60]);
    expect(legendClasses(new Map())).toEqual([]);
  });
});

describe('placeLabels', () => {
  const l = (x: number, y: number, priority: number) => ({ x, y, width: 40, height: 10, priority });
  it('keeps the higher-priority label of two that overlap', () => {
    expect(placeLabels([l(100, 100, 1), l(110, 102, 5), l(300, 100, 2)], 800, 600, 2, 10)).toEqual([1, 2]);
  });
  it('skips labels off screen and stops at the maximum', () => {
    expect(placeLabels([l(-100, 10, 9), l(50, 50, 1), l(200, 50, 1)], 800, 600, 2, 1)).toEqual([1]);
  });
});

describe('label policy', () => {
  it('shows fewer labels, farther apart, when zoomed out', () => {
    const far = labelPolicy(5);
    const mid = labelPolicy(6.5);
    const near = labelPolicy(10);
    expect(far.max).toBeLessThan(mid.max);
    expect(mid.max).toBeLessThan(near.max);
    expect(far.gap).toBeGreaterThan(near.gap);
    expect(far.names).toBe(false);
    expect(labelPolicy(8).names).toBe(true);
    expect(near.minArea).toBe(0);
  });
});

describe('status line', () => {
  const base: StatusInput = { pointsRendered: 0, surveys: 0, loading: 0, retryPending: 0, noticeShown: false };
  it('says what loads, in plain words, and never "complete" without points', () => {
    expect(viewStatus({ ...base, loading: 3 })).toEqual({ state: 'loading', text: 'Loading points…' });
    expect(viewStatus({ ...base, pointsRendered: 1_234_567, surveys: 3, loading: 2 })).toEqual({
      state: 'updating',
      text: '1.2 million points from 3 surveys',
    });
    expect(viewStatus({ ...base, pointsRendered: 27_926, surveys: 1 })).toEqual({ state: 'ready', text: '27,900 points from 1 survey' });
    expect(viewStatus({ ...base, retryPending: 4 }).text).toBe('Waiting for the data server…');
    expect(viewStatus({ ...base, pointsRendered: 10, surveys: 1, retryPending: 2 }).state).toBe('retry');
    expect(viewStatus(base)).toEqual({ state: 'empty', text: 'No points in this view.' });
  });
  it('hides itself while a notice explains the state', () => {
    expect(viewStatus({ ...base, pointsRendered: 10, surveys: 1, noticeShown: true })).toEqual({ state: 'hidden', text: '' });
  });
  it('gives screen readers one message per state, and none while more points arrive', () => {
    expect(statusAnnouncement({ state: 'ready', text: '5.0 million points from 3 surveys' })).toBe(
      'Loaded 5.0 million points from 3 surveys.',
    );
    expect(statusAnnouncement({ state: 'updating', text: 'x' })).toBe('');
    expect(statusAnnouncement({ state: 'hidden', text: '' })).toBe('');
    expect(statusAnnouncement({ state: 'loading', text: 'Loading points…' })).toBe('Loading points.');
  });
});
