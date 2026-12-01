import { expect, test, type Page } from '@playwright/test';
import { startNewGame, watchErrors } from './helpers';

async function screenOf(page: Page, wx: number, wy: number): Promise<{ x: number; y: number }> {
  return page.evaluate(
    ([x, y]) => {
      const out = { x: 0, y: 0 };
      window.__renderer?.camera.worldToScreen(x, y, out);
      return out;
    },
    [wx, wy],
  );
}

test.use({ viewport: { width: 1280, height: 900 } });

test('an armed tool opens the right panel in Build mode, Enter places and Escape leaves', async ({ page }) => {
  const errors = watchErrors(page);
  await startNewGame(page);
  const box = await page.getByTestId('map').boundingBox();
  if (!box) throw new Error('no map');
  await page.evaluate(() => {
    const site = window.__store?.getState().site;
    if (!site) return;
    const ids = new Set<number>();
    for (let y = 4880; y <= 5640; y += 10) for (let x = 2880; x <= 5720; x += 10) ids.add(site.parcelId[Math.floor(y / 10) * 800 + Math.floor(x / 10)]);
    window.__send?.({ type: 'buyParcels', ids: [...ids].filter((id) => site.parcelType[id] !== 6) });
  });
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    const c = window.__renderer?.camera;
    if (c) {
      c.x = 3900;
      c.y = 5300;
      c.zoom = 0.5;
      c.rotation = 0;
    }
  });
  await expect(page.getByTestId('build-panel')).toHaveCount(0);
  await page.getByTestId('tool-apron').click();
  const panel = page.getByTestId('build-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('build-place')).toBeVisible();
  // The options moved from the context bar into the panel and keep their test ids.
  await expect(panel.getByTestId('apron-mode-rect')).toBeVisible();
  await expect(panel.getByTestId('snap-mode-free')).toBeVisible();
  await panel.getByTestId('apron-mode-rect').click();

  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> => {
    const a = await screenOf(page, from.x, from.y);
    const b = await screenOf(page, to.x, to.y);
    await page.mouse.move(box.x + a.x, box.y + a.y);
    await page.mouse.down();
    await page.mouse.move(box.x + b.x, box.y + b.y, { steps: 4 });
    await page.mouse.up();
  };
  await drag({ x: 3800, y: 5260 }, { x: 4300, y: 5400 });
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.__store?.getState().airfield.aprons.length ?? 0)).toBe(1);

  // A second rectangle is dropped by Escape, which keeps the tool and the panel; the next Escape leaves the tool.
  await drag({ x: 3800, y: 5500 }, { x: 4300, y: 5600 });
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  expect(await page.evaluate(() => window.__store?.getState().airfield.aprons.length)).toBe(1);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  // The Cancel button leaves the tool too. The flyout stays open, so its card arms the tool again.
  await page.getByTestId('card-apron').click();
  await expect(panel).toBeVisible();
  await panel.getByTestId('build-cancel').click();
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

/** A runway and its parallel taxiway on bought land, with the camera over the runway. Returns where the map is on the page. */
async function runwayScene(page: Page): Promise<{ x: number; y: number }> {
  await startNewGame(page);
  await page.evaluate(() => {
    const site = window.__store?.getState().site;
    if (!site) return;
    const ids = new Set<number>();
    for (let y = 4880; y <= 5640; y += 10) for (let x = 2880; x <= 5720; x += 10) ids.add(site.parcelId[Math.floor(y / 10) * 800 + Math.floor(x / 10)]);
    window.__send?.({ type: 'buyParcels', ids: [...ids].filter((id) => site.parcelType[id] !== 6) });
  });
  await page.waitForTimeout(800);
  await page.evaluate(() => window.__send?.({ type: 'buildRunway', x: 3000, y: 5000, headingDeg: 90, lengthM: 1500, code: 'C', approach: 'precision', surface: 'asphalt', tier: 1 }));
  await expect.poll(() => page.evaluate(() => window.__store?.getState().airfield.runways.length ?? 0)).toBe(1);
  await page.evaluate(() => {
    const c = window.__renderer?.camera;
    if (c) {
      c.x = 3750;
      c.y = 5000;
      c.zoom = 0.45;
      c.rotation = 0;
    }
  });
  const box = await page.getByTestId('map').boundingBox();
  if (!box) throw new Error('no map');
  return box;
}

async function clickRunway(page: Page, box: { x: number; y: number }): Promise<void> {
  const p = await screenOf(page, 3700, 5000);
  await page.mouse.click(box.x + p.x, box.y + p.y);
}

test('a runway reselected after Escape opens in Select mode, not in Edit mode', async ({ page }) => {
  const errors = watchErrors(page);
  const box = await runwayScene(page);
  await clickRunway(page, box);
  await page.getByTestId('select-edit').click();
  await expect(page.getByTestId('edit-panel')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('edit-panel')).toHaveCount(0);
  await clickRunway(page, box);
  await expect(page.getByTestId('object-panel')).toBeVisible();
  await expect(page.getByTestId('edit-panel')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Extend arms the runway tool in extend mode, and Close deselects the runway', async ({ page }) => {
  const errors = watchErrors(page);
  const box = await runwayScene(page);
  await clickRunway(page, box);
  await page.getByTestId('rw-extend').click();
  await expect(page.getByTestId('build-panel')).toBeVisible();
  await expect(page.getByTestId('opt-runway-mode')).toHaveValue('extend');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('build-panel')).toHaveCount(0);
  await clickRunway(page, box);
  await expect(page.getByTestId('object-panel')).toBeVisible();
  await page.getByTestId('select-close').click();
  await expect(page.getByTestId('object-panel')).toHaveCount(0);
  expect(errors).toEqual([]);
});
