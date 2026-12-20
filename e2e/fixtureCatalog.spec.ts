import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { watchErrors } from './helpers';

/** Asset count of the kit catalog, read as text so the spec does not need a JSON import attribute. */
const catalogAssets: unknown[] = JSON.parse(readFileSync(new URL('../src/data/fixtures/catalog.json', import.meta.url), 'utf8')).assets;

test('the fixtures page bakes every kit asset of the catalog', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/?fixtures');
  const root = page.locator('[data-testid="fixtures"][data-ready="1"]');
  await expect(root).toBeVisible({ timeout: 60_000 });
  const baked = await root.getAttribute('data-baked');
  const total = await root.getAttribute('data-total');
  expect(total).toBe(String(catalogAssets.length));
  expect(baked).toBe(total);
  expect(await page.locator('[data-missing="1"]').count()).toBe(0);
  // The page is a fixed scroll box, so grow the viewport until every section fits and shoot the whole box.
  const scrollHeight = await root.evaluate((el) => el.scrollHeight);
  await page.setViewportSize({ width: 1600, height: Math.min(scrollHeight + 40, 16000) });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  await root.screenshot({ path: test.info().outputPath('fixture-catalog.png') });
  expect(errors).toEqual([]);
});
