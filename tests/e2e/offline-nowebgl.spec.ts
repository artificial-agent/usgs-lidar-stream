import { expect, test } from '@playwright/test';

// A browser without WebGL 2 (turned off, or not supported): the page must say
// so, and must not hang on "Starting…" with an error in the console. No
// network is needed: the page stops before it loads anything.

test.use({ launchOptions: { args: ['--disable-webgl2'] } });

test('says on the whole page that WebGL 2 is missing, without an error', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('https://basemaps.cartocdn.com/**', (r) => r.abort());
  await page.goto('/#-104.85000,39.65000,12.00,0,0');
  const fatal = page.locator('.fatal');
  await expect(fatal).toContainText('This viewer needs WebGL 2, which is off or not supported in this browser.');
  await expect(fatal).toHaveAttribute('role', 'alert');
  // The message names the app and links to the project.
  await expect(fatal).toContainText('LiDAR Explorer');
  await expect(fatal.getByRole('link')).toHaveAttribute('href', 'https://github.com/artificial-agent/usgs-lidar-stream');
  await expect(page.locator('#status-line')).toBeHidden();
  // The controls under the message do nothing: the keyboard cannot reach them.
  await expect(page.locator('#panel')).toHaveAttribute('inert', '');
  await expect(page.locator('#map-controls')).toHaveAttribute('inert', '');
  await page.keyboard.press('Tab');
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.fatal') !== null)).toBe(true);
  expect(errors).toEqual([]);
});
