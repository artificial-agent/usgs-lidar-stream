import { expect, test, type Page } from '@playwright/test';
import type { AppStats } from '../../src/main';

// Live tests: they use the real project index, the 3DEP bucket on AWS and the
// CARTO basemap. Software WebGL (no GPU in CI) draws millions of points too
// slowly for a screenshot, so the tests use a 1 M point budget.
const Q = '?budget=1';

// The first-visit intro card would cover the view: mark it as seen.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('lidar-explorer.intro-seen', '1'));
});

async function settle(page: Page): Promise<AppStats> {
  await page.waitForFunction(() => window.__lidar?.stats.settled === true, undefined, { timeout: 100_000 });
  // Let a few frames render after the last node arrives.
  await page.waitForTimeout(1500);
  return page.evaluate(() => ({ ...window.__lidar!.stats }));
}

test('streams points across projects for a known area without console errors', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(e.message));

  // Downtown Denver: covered by several overlapping projects (2008 to 2020).
  await page.goto(`/${Q}#-104.99000,39.74000,13.00,45,0`);
  const stats = await settle(page);
  await page.screenshot({ path: 'test-results/stream-denver.png' });
  console.log(`stats ${JSON.stringify(stats)}`);

  expect(stats.pointsLoaded).toBeGreaterThan(0);
  expect(stats.activeProjects.length).toBeGreaterThan(1);
  expect(consoleErrors).toEqual([]);
});

test('loads the sample overlays', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(e.message));
  await page.goto(`/${Q}`);
  await page.waitForFunction(() => window.__lidar !== undefined);
  await page.evaluate(() => window.__lidar!.loadSampleOverlays());
  await settle(page);
  await expect(page.locator('#overlay-info')).toContainText('GPS track');
  await expect(page.locator('#overlay-info')).toContainText('Cost map');
  await page.screenshot({ path: 'test-results/overlays.png' });
  expect(consoleErrors).toEqual([]);
});

test('searches a ZIP code and moves the camera there', async ({ page }) => {
  // Mocked Nominatim answer: the test does not depend on the external service.
  let requested = '';
  await page.route('https://nominatim.openstreetmap.org/**', async (route) => {
    requested = route.request().url();
    await route.fulfill({
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify([
        {
          lat: '39.7525',
          lon: '-104.9995',
          addresstype: 'postcode',
          display_name: '80202, Denver, Colorado, United States',
          boundingbox: ['39.5', '39.9', '-105.2', '-104.7'],
        },
      ]),
    });
  });
  await page.goto(`/${Q}#-100.00000,40.00000,5.00,0,0`);
  await page.waitForFunction(() => window.__lidar !== undefined);
  await page.fill('#search-input', '80202');
  await page.press('#search-input', 'Enter');
  await expect(page.locator('#search-results')).toContainText('80202, Denver, Colorado');
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 10_000 }).toMatch(/^#-104\.99950,39\.75250,13\.00,45,0$/);
  expect(new URL(requested).searchParams.get('postalcode')).toBe('80202');
});
