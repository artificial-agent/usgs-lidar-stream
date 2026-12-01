import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { AppStats } from '../../src/main';

// Offline tests: the project index, the 3DEP bucket and the basemap are mocked
// with fixtures, so these tests do not depend on external services.

const fixture = (name: string): Buffer => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
const CATALOG = fixture('catalog-denver.json');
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
  /** Show the first-visit intro card (default: the visitor has closed it before). */
  readonly intro?: boolean;
}

async function mockWorld(page: Page, o: MockOptions = {}): Promise<{ nodeRequests: () => number }> {
  let catalogFails = o.catalogFailures ?? 0;
  let nodeFails = o.nodeFailures ?? 0;
  let nodeRequests = 0;
  if (!o.intro) {
    await page.addInitScript(() => {
      try {
        localStorage.setItem('lidar-explorer.intro-seen', '1');
      } catch {
        // No storage: the intro shows, and the test closes it.
      }
    });
  }
  await page.route('**/catalog.json', (r) =>
    catalogFails-- > 0 ? r.fulfill({ status: 503, body: '' }) : r.fulfill({ contentType: 'application/json', body: CATALOG }),
  );
  await page.route('https://basemaps.cartocdn.com/**', (r) =>
    r.fulfill({ contentType: 'application/json', headers: CORS, body: JSON.stringify({ version: 8, sources: {}, layers: [] }) }),
  );
  await page.route(`${BUCKET}/ept.json`, (r) => r.fulfill({ contentType: 'application/json', headers: CORS, body: EPT }));
  await page.route(`${BUCKET}/ept-hierarchy/0-0-0-0.json`, (r) =>
    r.fulfill({ contentType: 'application/json', headers: CORS, body: '{"0-0-0-0": 27926}' }),
  );
  await page.route(`${BUCKET}/ept-data/0-0-0-0.laz`, (r) => {
    nodeRequests++;
    return nodeFails-- > 0
      ? r.fulfill({ status: 503, headers: CORS, body: '' })
      : r.fulfill({ contentType: 'application/octet-stream', headers: CORS, body: LAZ });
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
  await expect(page.locator('#status-line')).toHaveText('27,900 points from 1 survey');
  await expect(page.locator('#status-live')).toHaveText('Loaded 27,900 points from 1 survey.');
  await expect(page.locator('#progress')).toBeHidden();
  await expect(page.locator('#notice')).toBeHidden();
  // Point readout: move over the centre of the view, where the node has points.
  const box = (await page.locator('#deck').boundingBox())!;
  await expect
    .poll(
      async () => {
        await page.mouse.move(box.width / 2 + Math.random() * 20, box.height / 2 + Math.random() * 20);
        return page.locator('#readout').textContent();
      },
      { timeout: 20_000 },
    )
    .toContain('Height above sea level');
  await expect(page.locator('#readout')).toContainText('CO Denver, 2008');
  // Plain words only: no raw survey id.
  await expect(page.locator('#readout')).not.toContainText('CO_Denver_2008');
  // The readout is a tooltip next to the pointer, and it goes when the pointer leaves the map.
  const tip = (await page.locator('#readout').boundingBox())!;
  expect(tip.x).toBeGreaterThan(box.width / 2 - 40);
  await page.locator('#panel').hover();
  await expect(page.locator('#readout')).toBeHidden();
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
  await expect(page.locator('#notice')).toContainText('The list of surveys did not load');
  await expect(page.locator('#notice-action')).toHaveText('Try again');
  await page.locator('#notice-action').click();
  const stats = await settled(page);
  expect(stats.pointsLoaded).toBeGreaterThan(0);
  await expect(page.locator('#notice')).toBeHidden();
});

test('explains an empty view and the overview zoom, with a next step for each', async ({ page }) => {
  await mockWorld(page);
  await page.goto('/?budget=1#-100.00000,45.00000,12.00,0,0');
  await expect(page.locator('#notice-text')).toHaveText('No laser scan survey covers this place.');
  // The notice explains the state: no status line and no second message in the legend.
  await expect(page.locator('#status-line')).toBeHidden();
  await expect(page.locator('#color-mode')).toBeEnabled();
  await expect(page.locator('#legend')).not.toContainText('No points');
  await page.locator('#notice-action').click();
  // The nearest survey is the Denver fixture; its points stream there.
  const stats = await settled(page);
  expect(stats.pointsLoaded).toBe(27926);
  await expect(page.locator('#notice')).toBeHidden();
  // The jump is a history step: Back returns to the empty view.
  await page.goBack();
  await expect(page.locator('#notice-text')).toHaveText('No laser scan survey covers this place.');
  await page.evaluate(() => window.__lidar!.jumpTo({ longitude: -100, latitude: 40, zoom: 5, pitch: 0, bearing: 0 }));
  await expect(page.locator('#notice')).toContainText('Zoom in to see the 3D points');
  await expect(page.locator('#notice-action')).toHaveText('Zoom in to see points');
  await expect(page.locator('#legend')).toContainText('Survey outlines: year of the survey');
  // The point settings do nothing in the overview: they are off, with a reason.
  await expect(page.locator('#overview-note')).toBeVisible();
  await expect(page.locator('#color-mode')).toBeDisabled();
  await expect(page.locator('#shading')).toBeDisabled();
  await expect(page.locator('#footprints')).toBeEnabled();
  await page.locator('#notice-action').click();
  await expect(page.locator('#notice-text')).toHaveText('No laser scan survey covers this place.');
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#-100.00000,40.00000,12.00,45,0');
});

test('the classification legend lists only the classes in view', async ({ page }) => {
  await mockWorld(page);
  await page.goto(`/?budget=1${DENVER}`);
  await settled(page);
  await page.selectOption('#color-mode', 'classification');
  await expect(page.locator('#legend')).toContainText('Ground');
  await expect(page.locator('#legend')).not.toContainText('Bridge deck');
  // The setting goes to the URL, so that a shared link shows the same.
  await expect.poll(() => new URL(page.url()).search).toBe('?budget=1&color=surface');
});

test('a shared link restores the view settings and follows the Back button', async ({ page }) => {
  await mockWorld(page);
  await page.goto(`/?budget=1&color=surface&shading=0&bareground=1${DENVER}`);
  await expect(page.locator('#color-mode')).toHaveValue('classification');
  await expect(page.locator('#shading')).not.toBeChecked();
  await expect(page.locator('#ground-only')).toBeChecked();
  await settled(page);
  await expect(page.locator('#legend')).toContainText('Ground');
  // A jump with a history step, then Back: the camera returns to the first view.
  await page.evaluate(() =>
    window.__lidar!.navigateTo({ longitude: -104.9, latitude: 39.7, zoom: 13, pitch: 0, bearing: 0 }, { push: true }),
  );
  await expect.poll(() => new URL(page.url()).hash).toBe('#-104.90000,39.70000,13.00,0,0');
  await page.goBack();
  await expect.poll(() => page.evaluate(() => location.hash)).toBe(DENVER);
  await expect.poll(() => page.evaluate(() => window.__lidar!.stats.settled)).toBe(true);
  expect(new URL(page.url()).search).toBe('?budget=1&color=surface&shading=0&bareground=1');
});

test('a click on a survey outline in the overview flies to the survey', async ({ page }) => {
  const errors = collectErrors(page);
  await mockWorld(page);
  // Zoom 7: the overview; the view centre is inside the fixture footprint.
  await page.goto('/?budget=1#-104.85000,39.65000,7.00,0,0');
  await expect(page.locator('#legend')).toContainText('Survey outlines');
  // Outlines off and on again: they come back. (deck.gl cannot draw a layer object again after its removal.)
  await page.locator('#section-display > summary').click();
  await page.locator('#footprints').uncheck();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.locator('#footprints').check();
  const box = (await page.locator('#deck').boundingBox())!;
  await expect
    .poll(
      async () => {
        await page.mouse.move(box.width / 2 + Math.random() * 4, box.height / 2);
        return page.locator('#readout').textContent();
      },
      { timeout: 20_000 },
    )
    .toContain('CO Denver, 2008');
  await expect(page.locator('#readout')).toContainText('Click to go there.');
  await page.mouse.click(box.width / 2, box.height / 2);
  // The whole survey fits at a streaming zoom: the camera frames it from above, and its points stream.
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 20_000 }).toMatch(/^#-104\.\d+,39\.\d+,(9|1\d)\.\d\d,0,0$/);
  const stats = await settled(page);
  expect(stats.pointsLoaded).toBe(27926);
  await page.goBack();
  await expect(page.locator('#legend')).toContainText('Survey outlines');
  expect(errors).toEqual([]);
});

test('folds the basemap credits and credits the point data', async ({ page }) => {
  await mockWorld(page);
  await page.goto(`/?budget=1${DENVER}`);
  const attrib = page.locator('.maplibregl-ctrl-attrib');
  await expect(attrib.locator('a[href="https://www.usgs.gov/3d-elevation-program"]')).toHaveText('LiDAR: USGS 3DEP');
  await expect(attrib).toHaveClass(/maplibregl-compact/);
  await expect(attrib).not.toHaveClass(/maplibregl-compact-show/);
  // The (i) button sits above the deck.gl canvas, so that a click reaches it.
  await attrib.locator('summary').click();
  await expect(attrib).toHaveClass(/maplibregl-compact-show/);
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
  // The header with the Hide button stays in view while the sheet body scrolls.
  await page.evaluate(() => document.querySelectorAll('#panel details').forEach((d) => ((d as HTMLDetailsElement).open = true)));
  await page.evaluate(() => (document.getElementById('panel-body')!.scrollTop = 10_000));
  expect(await onTop(page, '#panel-toggle')).toBe(true);
  // The sheet never covers the map controls.
  for (const id of ['#zoom-in', '#compass', '#view-3d']) expect(await onTop(page, id)).toBe(true);
});

/** True when the element is the topmost element at its center (nothing covers it). */
async function onTop(page: Page, selector: string): Promise<boolean> {
  return page.locator(selector).evaluate((e) => {
    const b = e.getBoundingClientRect();
    if (b.width === 0 || b.bottom < 0 || b.top > innerHeight) return false;
    const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return top !== null && (top === e || e.contains(top));
  });
}

test.describe('on a touch screen', () => {
  test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });

  test('uses touch help and targets of at least 44 px', async ({ page }) => {
    await mockWorld(page);
    await page.goto(`/?budget=1${DENVER}`);
    await page.locator('#panel-toggle').click();
    await expect(page.locator('#hint')).toContainText('Pinch to zoom');
    await page.evaluate(() => document.querySelectorAll('#panel details').forEach((d) => ((d as HTMLDetailsElement).open = true)));
    await expect(page.locator('.maplibregl-ctrl-attrib-button')).toBeVisible();
    const small = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '#panel button, #panel select, #panel input:not([type=file]):not([type=checkbox]), #panel summary, #panel label.check, #panel label.file, #map-controls button',
        ),
      ]
        .filter((e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height < 44)
        .map((e) => `${e.id || e.textContent?.trim()}: ${e.getBoundingClientRect().height}`),
    );
    expect(small).toEqual([]);
    // The (i) button of the basemap credits: 44 px in both directions, and the open sheet does not cover it.
    const attrib = (await page.locator('.maplibregl-ctrl-attrib-button').boundingBox())!;
    expect(attrib.width).toBeGreaterThanOrEqual(44);
    expect(attrib.height).toBeGreaterThanOrEqual(44);
    expect(await onTop(page, '.maplibregl-ctrl-attrib-button')).toBe(true);
  });

  test('folds the sheet after a search, so that the map shows the place', async ({ page }) => {
    await mockNominatim(page);
    await mockWorld(page);
    await page.goto(`/?budget=1${DENVER}`);
    await page.locator('#panel-toggle').click();
    await expect(page.locator('#panel-body')).toBeVisible();
    await page.fill('#search-input', 'Springfield');
    await page.press('#search-input', 'Enter');
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#-89\.65000,39\.80000/);
    await expect(page.locator('#panel-body')).toBeHidden();
    await expect(page.locator('#panel-toggle')).toHaveText('Settings');
    // The focus does not stay on the hidden search field.
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('panel-toggle');
    // Open again: the result is there.
    await page.locator('#panel-toggle').click();
    await expect(page.locator('#search-results')).toContainText('Showing: Springfield, Sangamon County');
  });
});

for (const size of [
  { width: 750, height: 342 },
  { width: 640, height: 360 },
]) {
  test.describe(`on a phone in landscape, ${size.width} x ${size.height}`, () => {
    test.use({ viewport: size, isMobile: true, hasTouch: true });

    test('uses the phone layout, starts folded and leaves most of the map visible', async ({ page }) => {
      await mockWorld(page);
      await page.goto(`/?budget=1${DENVER}`);
      await expect(page.locator('#panel-toggle')).toHaveText('Settings');
      await expect(page.locator('#panel-body')).toBeHidden();
      // The map buttons are at the top right.
      const zoomIn = (await page.locator('#zoom-in').boundingBox())!;
      expect(zoomIn.x).toBeGreaterThan(size.width / 2);
      expect(zoomIn.y).toBeLessThan(20);
      await page.locator('#panel-toggle').click();
      await expect(page.locator('#panel-body')).toBeVisible();
      await page.evaluate(() => document.querySelectorAll('#panel details').forEach((d) => ((d as HTMLDetailsElement).open = true)));
      const open = (await page.locator('#panel').boundingBox())!;
      expect(open.width * open.height).toBeLessThan(0.4 * size.width * size.height);
      for (const id of ['#zoom-in', '#zoom-out', '#compass', '#view-2d', '#view-3d', '#panel-toggle', '.maplibregl-ctrl-attrib-button'])
        expect(await onTop(page, id), id).toBe(true);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  });
}

test('shows the intro card on the first visit; Esc closes it without a camera move', async ({ page }) => {
  const errors = collectErrors(page);
  await mockWorld(page, { intro: true });
  await page.goto(`/?budget=1${DENVER}`);
  const intro = page.locator('#intro');
  await expect(intro).toBeVisible();
  await expect(intro).toContainText('Not affiliated with the USGS');
  await expect(intro.getByRole('link', { name: /GitHub/ })).toHaveAttribute(
    'href',
    'https://github.com/artificial-agent/usgs-lidar-stream',
  );
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('intro');
  await page.waitForTimeout(500);
  const hash = await page.evaluate(() => location.hash);
  await page.keyboard.press('Escape');
  await expect(intro).toBeHidden();
  // Nothing had the focus before the card: it goes to the About button, not to the page.
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('about-open');
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => location.hash)).toBe(hash);
  // Not again after a reload.
  await page.reload();
  await expect(page.locator('#panel')).toBeVisible();
  await expect(intro).toBeHidden();
  // About opens it again; a "Try" place moves the camera and gives the focus back.
  await page.locator('#about-open').click();
  await expect(intro).toBeVisible();
  await intro.getByRole('button', { name: /Manhattan/ }).click();
  await expect(intro).toBeHidden();
  await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#-74\.0/);
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('about-open');
  // The card is not modal. Esc in the search box closes it, and the focus stays in the box.
  await page.locator('#about-open').click();
  await expect(intro).toBeVisible();
  await page.locator('#search-input').click();
  await page.keyboard.press('Escape');
  await expect(intro).toBeHidden();
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('search-input');
  expect(errors).toEqual([]);
});

test('the intro card works when the browser blocks storage', async ({ page }) => {
  const errors = collectErrors(page);
  await page.addInitScript(() => {
    for (const name of ['localStorage', 'sessionStorage'])
      Object.defineProperty(window, name, {
        get() {
          throw new DOMException('blocked', 'SecurityError');
        },
      });
  });
  await mockWorld(page, { intro: true });
  await page.goto(`/?budget=1${DENVER}`);
  await expect(page.locator('#intro')).toBeVisible();
  await page.locator('#intro-start').click();
  await expect(page.locator('#intro')).toBeHidden();
  await settled(page);
  expect(errors).toEqual([]);
});

test('the panel comes first in the tab order', async ({ page }) => {
  await mockWorld(page);
  await page.goto(`/?budget=1${DENVER}`);
  await expect(page.locator('#panel')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('about-open');
});

test('map controls zoom, turn north and switch between 2D and 3D', async ({ page }) => {
  await mockWorld(page);
  await page.goto('/#-104.85000,39.65000,12.00,45,30');
  await expect(page.locator('#view-3d')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#zoom-in').click();
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#-104.85000,39.65000,13.00,45,30');
  await page.locator('#zoom-out').click();
  await page.locator('#compass').click();
  await page.locator('#view-2d').click();
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#-104.85000,39.65000,12.00,0,0');
  await expect(page.locator('#view-2d')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#view-3d')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#compass')).toContainText('N');
});

test('the panel never covers the map controls on a short laptop screen', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 650 });
  await mockWorld(page);
  await page.goto(`/?budget=1${DENVER}`);
  await page.evaluate(() => document.querySelectorAll('#panel details').forEach((d) => ((d as HTMLDetailsElement).open = true)));
  for (const id of ['#zoom-in', '#zoom-out', '#compass', '#view-2d', '#view-3d']) expect(await onTop(page, id)).toBe(true);
});

/** Nominatim answers three Springfields, and nothing for "xyzzy". Returns the request count. */
async function mockNominatim(page: Page): Promise<() => number> {
  let requests = 0;
  const answer = [
    ['Springfield, Sangamon County, Illinois', -89.65, 39.8],
    ['Springfield, Greene County, Missouri', -93.29, 37.21],
    ['Springfield, Lane County, Oregon', -123.02, 44.05],
  ].map(([name, lon, lat]) => ({ display_name: `${name}, United States`, addresstype: 'city', lon: String(lon), lat: String(lat) }));
  await page.route('https://nominatim.openstreetmap.org/**', (r) => {
    requests++;
    const empty = new URL(r.request().url()).searchParams.get('q') === 'xyzzy';
    return r.fulfill({ contentType: 'application/json', headers: CORS, body: JSON.stringify(empty ? [] : answer) });
  });
  return () => requests;
}

test('search folds the other matches, clears old messages and asks Nominatim once per query', async ({ page }) => {
  const requests = await mockNominatim(page);
  await mockWorld(page);
  await page.goto(`/${DENVER}`);
  const results = page.locator('#search-results');
  await page.fill('#search-input', 'xyzzy');
  await page.press('#search-input', 'Enter');
  await expect(results).toContainText('No place in the United States matches');
  // A changed text removes the old message.
  await page.fill('#search-input', 'Springfield');
  await expect(results).toBeEmpty();
  await page.press('#search-input', 'Enter');
  await expect(results).toContainText('Showing: Springfield, Sangamon County, Illinois (city)');
  await expect(page.locator('#search-list')).toBeHidden();
  await page.locator('#search-more').click();
  await page
    .locator('#search-list')
    .getByRole('button', { name: /Oregon/ })
    .click();
  await expect(results).toContainText('Showing: Springfield, Lane County, Oregon');
  await expect(page.locator('#search-list')).toBeHidden();
  await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#-123\.02000,44\.05000/);
  // The same query again: from the cache.
  await page.press('#search-input', 'Enter');
  await expect(results).toContainText('Showing: Springfield, Sangamon County');
  expect(requests()).toBe(2);
  // On a large screen the panel stays open.
  await expect(page.locator('#panel-body')).toBeVisible();
  // Back: the camera leaves the place, and the old result goes.
  await page.goBack();
  await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#-123\.02000,44\.05000/);
  await expect(results).toBeEmpty();
  // An empty search says what to type.
  await page.fill('#search-input', '');
  await page.press('#search-input', 'Enter');
  await expect(results).toHaveText('Type a town, a state, or a ZIP code.');
  expect(requests()).toBe(2);
});

test('Your data: plain errors next to the file input, a coverage warning, and a note for a clamped Max points', async ({ page }) => {
  await mockWorld(page);
  await page.goto(`/?budget=1${DENVER}`);
  await settled(page);
  await page.locator('#section-data summary').click();
  await expect(page.locator('#clear-overlays')).toBeDisabled();
  await expect(page.locator('#costmap-opacity')).toBeDisabled();
  await page
    .locator('#trajectory-file')
    .setInputFiles({ name: 'track.geojson', mimeType: 'application/json', buffer: Buffer.from('{bad json') });
  await expect(page.locator('#trajectory-msg')).toHaveText('Could not read track.geojson: it is not a valid GeoJSON, KML or GPX file.');
  await page.locator('#costmap-file').setInputFiles({ name: 'fake.tif', mimeType: 'image/tiff', buffer: Buffer.from('not a tiff at all') });
  await expect(page.locator('#costmap-msg')).toHaveText('Could not read fake.tif: it is not a valid GeoTIFF file.');
  const paris = {
    type: 'LineString',
    coordinates: [
      [2.29, 48.85],
      [2.35, 48.86],
    ],
  };
  await page
    .locator('#trajectory-file')
    .setInputFiles({ name: 'paris.geojson', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(paris)) });
  await expect(page.locator('#trajectory-msg')).toHaveText('No LiDAR survey covers paris.geojson. The track shows on flat ground.');
  await expect(page.locator('#trajectory-name')).toHaveText('paris.geojson');
  await expect(page.locator('#overlay-info')).toContainText('GPS track: 1 line');
  await expect(page.locator('#clear-overlays')).toBeEnabled();
  await page.locator('#clear-overlays').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#trajectory-name')).toHaveText('Choose file');
  await expect(page.locator('#trajectory-msg')).toBeEmpty();
  // The button turns itself off; the keyboard focus goes to "Load example", not to the page.
  await expect(page.locator('#clear-overlays')).toBeDisabled();
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('sample-overlays');

  await page.locator('#section-quality summary').click();
  await expect(page.locator('#target-px')).toHaveValue('7');
  await expect(page.locator('#target-px-value')).toHaveText('High');
  await page.locator('#budget').fill('1000');
  await page.locator('#budget').press('Tab');
  await expect(page.locator('#budget')).toHaveValue('50');
  await expect(page.locator('#budget-note')).toHaveText('The maximum is 50 million.');
});

test('a second flight to the same place moves the camera again, and Max points stays in the address', async ({ page }) => {
  await mockWorld(page);
  await page.goto(`/?budget=1${DENVER}`);
  await settled(page);
  const target = { longitude: -104.86, latitude: 39.66, zoom: 12, pitch: 0, bearing: 0 };
  const there = '#-104.86000,39.66000,12.00,0,0';
  const hash = (): Promise<string> => page.evaluate(() => location.hash);
  await page.evaluate((t) => window.__lidar!.navigateTo(t, { animate: true }), target);
  await expect.poll(hash, { timeout: 15_000 }).toBe(there);
  // The user pans away with the mouse.
  const box = (await page.locator('#deck').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 200, box.y + box.height / 2 + 60, { steps: 6 });
  await page.mouse.up();
  await expect.poll(hash).not.toBe(there);
  // The same target again (a repeated search): deck.gl must not ignore it.
  await page.evaluate((t) => window.__lidar!.navigateTo(t, { animate: true }), target);
  await expect.poll(hash, { timeout: 15_000 }).toBe(there);
  // After the flight the engine streams again: the fixture node is in view.
  await expect.poll(() => page.evaluate(() => window.__lidar!.stats.pointsLoaded), { timeout: 30_000 }).toBeGreaterThan(0);

  // Max points: the address follows the field.
  await page.locator('#section-quality > summary').click();
  await page.locator('#budget').fill('3');
  await page.locator('#budget').press('Tab');
  await expect.poll(() => page.evaluate(() => location.search)).toContain('budget=3');
});
