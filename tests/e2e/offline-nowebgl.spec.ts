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
  await expect(page.locator('.fatal')).toContainText('This viewer needs WebGL 2, which is off or not supported in this browser.');
  await expect(page.locator('.fatal')).toHaveAttribute('role', 'alert');
  await expect(page.locator('#status-line')).toBeHidden();
  expect(errors).toEqual([]);
});
