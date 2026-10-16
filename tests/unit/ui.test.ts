import { describe, expect, it } from 'vitest';
import { placeLabels } from '../../src/render/labels';
import { viewNotice, type NoticeInput } from '../../src/ui/notice';
import { formatLatLng, formatPointInfo } from '../../src/ui/readout';
import { metersPerPixel, scaleBar } from '../../src/ui/scale';
import { clampBudget, formatHash, hasDebug, parseBudget, parseHash } from '../../src/ui/url';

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
  const base: NoticeInput = { catalog: { status: 'ready' }, zoom: 12, minZoom: 9, activeProjects: 2, pointsRendered: 10, retryPending: 0, inFlight: 0 };
  it('explains each empty state', () => {
    expect(viewNotice({ ...base, catalog: { status: 'loading' } })!.text).toContain('Loading');
    expect(viewNotice({ ...base, catalog: { status: 'failed', message: 'HTTP 503' } })).toEqual({ text: 'The project index did not load (HTTP 503).', retry: true });
    expect(viewNotice({ ...base, zoom: 5 })!.text).toContain('Zoom in');
    expect(viewNotice({ ...base, activeProjects: 0 })!.text).toBe('No 3DEP LiDAR in this view.');
    expect(viewNotice({ ...base, pointsRendered: 0, retryPending: 3 })!.text).toContain('tries again');
    expect(viewNotice(base)).toBeNull();
  });
});

describe('readout', () => {
  it('formats a point', () => {
    expect(formatLatLng(-104.99, 39.74)).toBe('39.74000 N, 104.99000 W');
    expect(formatPointInfo({ lng: -105, lat: 39, z: 1609.3, classCode: 6, className: 'Building', project: 'CO_Denver_2008', year: 2008 })).toEqual([
      '39.00000 N, 105.00000 W',
      'Elevation 1609.3 m (5280 ft)',
      'Class 6: Building',
      'CO_Denver_2008 (2008)',
    ]);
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

describe('status line', () => {
  it('summarises the streaming state', async () => {
    const { formatStatus } = await import('../../src/ui/hud');
    expect(formatStatus({ pointsRendered: 1_234_567, projects: 3, inFlight: 2, retryPending: 0, streaming: true })).toBe('1.23 M points | 3 projects | loading 2 tiles');
    expect(formatStatus({ pointsRendered: 500, projects: 1, inFlight: 0, retryPending: 0, streaming: true })).toBe('500 points | 1 project | complete');
    expect(formatStatus({ pointsRendered: 0, projects: 1, inFlight: 0, retryPending: 4, streaming: true })).toBe('0 points | 1 project | 4 waiting for retry');
    expect(formatStatus({ pointsRendered: 0, projects: 0, inFlight: 0, retryPending: 0, streaming: false })).toBe('Overview: project outlines');
  });
});
