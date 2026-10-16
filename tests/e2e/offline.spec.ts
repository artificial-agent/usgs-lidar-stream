import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { AppStats } from '../../src/main';

// Offline tests: the project index, the 3DEP bucket and the basemap are mocked
// with fixtures, so these tests do not depend on external services.

const fixture = (name: string): Buffer => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
const CATALOG = fixture('catalog-denver.geojson');
const EPT = fixture('CO_Denver_2008-ept.json');
const LAZ = fixture('CO_Denver_2008-0-0-0-0.laz');
const BUCKET = 'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CO_Denver_2008';
const CORS = { 'access-control-allow-origin': '*' };
// Inside the CO_Denver_2008 footprint (downtown Denver is in a hole of it).
const DENVER = '#-104.85000,39.65000,12.00,0,0';

interface MockOptions {
  /** HTTP 503 answers for the root node before the real file. */
  readonly nodeFailures?: number;
  /** HTTP 503 answers for the project index before the real file. */
  readonly catalogFailures?: number;
}

async function mockWorld(page: Page, o: MockOptions = {}): Promise<{ nodeRequests: () => number }> {
  let catalogFails = o.catalogFailures ?? 0;
  let nodeFails = o.nodeFailures ?? 0;
  let nodeRequests = 0;
  await page.route('**/catalog.geojson', (r) => (catalogFails-- > 0 ? r.fulfill({ status: 503, body: '' }) : r.fulfill({ contentType: 'application/json', body: CATALOG })));
  await page.route('https://basemaps.cartocdn.com/**', (r) => r.fulfill({ contentType: 'application/json', headers: CORS, body: JSON.stringify({ version: 8, sources: {}, layers: [] }) }));
  await page.route(`${BUCKET}/ept.json`, (r) => r.fulfill({ contentType: 'application/json', headers: CORS, body: EPT }));
  await page.route(`${BUCKET}/ept-hierarchy/0-0-0-0.json`, (r) => r.fulfill({ contentType: 'application/json', headers: CORS, body: '{"0-0-0-0": 27926}' }));
  await page.route(`${BUCKET}/ept-data/0-0-0-0.laz`, (r) => {
    nodeRequests++;
    return nodeFails-- > 0 ? r.fulfill({ status: 503, headers: CORS, body: '' }) : r.fulfill({ contentType: 'application/octet-stream', headers: CORS, body: LAZ });
  });
  return { nodeRequests: () => nodeRequests };
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    // A mocked 503 shows as a failed resource load in the console; that is the scenario under test.
    if (m.type() === 'error' && !m.text().includes('503')) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

async function settled(page: Page): Promise<AppStats> {
  await page.waitForFunction(() => window.__lidar?.stats.settled === true, undefined, { timeout: 60_000 });
  return page.evaluate(() => ({ ...window.__lidar!.stats }));
}

test('streams the fixture node, shows a readout and has no console errors', async ({ page }) => {
  const errors = collectErrors(page);
  await mockWorld(page);
  await page.goto(`/?budget=1${DENVER}`);
  const stats = await settled(page);
  expect(stats.pointsLoaded).toBe(27926);
  expect(stats.activeProjects).toEqual(['CO_Denver_2008']);
  // The stats copy the colour range once a second.
  await expect.poll(() => page.evaluate(() => window.__lidar!.stats.zRange)).not.toBeNull();
  await expect(page.locator('#status-line')).toContainText('complete');
  await expect(page.locator('#notice')).toBeHidden();
  // Point readout: move over the centre of the view, where the node has points.
  const box = (await page.locator('#deck').boundingBox())!;
  await expect
    .poll(async () => {
      await page.mouse.move(box.width / 2 + Math.random() * 20, box.height / 2 + Math.random() * 20);
      return page.locator('#readout').textContent();
    }, { timeout: 20_000 })
    .toContain('Elevation');
  await expect(page.locator('#readout')).toContainText('CO_Denver_2008 (2008)');
  expect(errors).toEqual([]);
});

test('recovers from HTTP 503 answers for a node', async ({ page }) => {
  const errors = collectErrors(page);
  const world = await mockWorld(page, { nodeFailures: 3 });
  await page.goto(`/?budget=1${DENVER}`);
  // Backoff 1 s, 2 s, 4 s: the fourth request succeeds after about 7 s.
  const stats = await settled(page);
  expect(stats.pointsLoaded).toBe(27926);
  expect(world.nodeRequests()).toBe(4);
  expect(stats.errors.some((e) => e.includes('503'))).toBe(true);
  expect(errors).toEqual([]);
});

test('offers a retry when the project index does not load', async ({ page }) => {
  collectErrors(page);
  await mockWorld(page, { catalogFailures: 1 });
  await page.goto(`/?budget=1${DENVER}`);
  await expect(page.locator('#notice')).toContainText('The project index did not load');
  await page.locator('#notice-retry').click();
  const stats = await settled(page);
  expect(stats.pointsLoaded).toBeGreaterThan(0);
  await expect(page.locator('#notice')).toBeHidden();
});

test('explains an empty view and the overview zoom', async ({ page }) => {
  await mockWorld(page);
  await page.goto('/#-100.00000,45.00000,12.00,0,0');
  await expect(page.locator('#notice-text')).toHaveText('No 3DEP LiDAR in this view.');
  await page.evaluate(() => window.__lidar!.jumpTo({ longitude: -100, latitude: 40, zoom: 5, pitch: 0, bearing: 0 }));
  await expect(page.locator('#notice')).toContainText('Zoom in to load points');
  await expect(page.locator('#legend')).toContainText('year of acquisition');
});

test('the classification legend lists only the classes in view', async ({ page }) => {
  await mockWorld(page);
  await page.goto(`/?budget=1${DENVER}`);
  await settled(page);
  await page.selectOption('#color-mode', 'classification');
  await expect(page.locator('#legend')).toContainText('2 Ground');
  await expect(page.locator('#legend')).not.toContainText('Bridge deck');
});

test('fits a phone screen: the panel folds and the page does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockWorld(page);
  await page.goto(`/?budget=1${DENVER}`);
  await expect(page.locator('#panel-toggle')).toHaveText('Settings');
  await expect(page.locator('#panel-body')).toBeHidden();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const panel = (await page.locator('#panel').boundingBox())!;
  expect(panel.height).toBeLessThan(844 * 0.2);
  await page.locator('#panel-toggle').click();
  await expect(page.locator('#panel-body')).toBeVisible();
  const open = (await page.locator('#panel').boundingBox())!;
  expect(open.height).toBeLessThanOrEqual(844 * 0.53);
  expect(open.x + open.width).toBeLessThanOrEqual(390);
});
