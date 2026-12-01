import { expect, test, type Page } from '@playwright/test';
import { startNewGame, watchErrors } from './helpers';

/** HUD zones of UI revision 6 section 4.1. Popovers are the only layer allowed over them, so they are not listed. */
const ZONES = ['top-bar', 'tool-rail', 'build-menu', 'guide', 'minimap', 'minimap-show', 'task-bar', 'context-bar', 'item-panel', 'object-panel', 'build-panel', 'edit-panel', 'area-bulldoze', 'parcel'];

interface Box {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxes(page: Page): Promise<Box[]> {
  const out: Box[] = [];
  for (const id of ZONES) {
    const loc = page.getByTestId(id);
    if ((await loc.count()) === 0 || !(await loc.first().isVisible())) continue;
    const b = await loc.first().boundingBox();
    if (b) out.push({ id, ...b });
  }
  return out;
}

/** No two zones intersect and none leaves the viewport (rule 4.2.6). */
async function expectApart(page: Page, label: string): Promise<void> {
  const vp = page.viewportSize();
  if (!vp) throw new Error('no viewport');
  const list = await boxes(page);
  for (const a of list) {
    expect(a.x >= -0.5 && a.y >= -0.5 && a.x + a.width <= vp.width + 0.5 && a.y + a.height <= vp.height + 0.5, `${label}: ${a.id} inside the viewport`).toBe(true);
  }
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      const apart = a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5;
      expect(apart, `${label}: ${a.id} and ${b.id} overlap`).toBe(true);
    }
  }
}

/** Viewport sizes and UI scale percents (0 keeps Auto). Scaled cases check the zones still stay apart (UI revision 6 section 4.3). */
for (const [w, h, scale] of [
  [1280, 720, 0],
  [1440, 900, 0],
  [1920, 1080, 0],
  [1440, 900, 150],
  [1280, 720, 125],
] as const) {
  test(`HUD zones never overlap at ${w} by ${h}${scale ? ` with UI scale ${scale}` : ''}`, async ({ page }) => {
    const errors = watchErrors(page);
    if (scale) await page.addInitScript((pct: number) => localStorage.setItem('airfield.uiScale', String(pct)), scale);
    await page.setViewportSize({ width: w, height: h });
    await startNewGame(page);
    await expectApart(page, 'start');

    // A flyout with an open variant tray and the context bar of the armed tool.
    await page.getByTestId('tool-stands').click();
    await page.getByTestId('card-contact').click();
    await expect(page.getByTestId('tray-contact')).toBeVisible();
    await expectApart(page, 'flyout with tray');
    await expect(page.getByTestId('build-panel')).toBeVisible();
    await expectApart(page, 'build panel');

    // The stations flyout with a level tray.
    await page.getByTestId('tool-stations').click();
    await page.getByTestId('card-security').click();
    await expectApart(page, 'stations tray');

    // Minimap in each state.
    for (const m of ['Semi', 'Hide']) {
      await page.getByTestId('minimap-mode').getByRole('button', { name: m }).click();
      await expectApart(page, `minimap ${m}`);
    }
    await page.getByTestId('minimap-show').click();

    // Each popover opens alone.
    await page.getByTestId('task-select').click();
    for (const id of ['aircraft', 'stands']) {
      await page.getByTestId(id).click();
      await expect(page.getByTestId(`${id}-pop`)).toBeVisible();
      await expectApart(page, `${id} popover`);
    }
    await page.getByTestId('alert-bell').click();
    await expect(page.getByTestId('stands-pop')).toHaveCount(0);
    await expect(page.getByTestId('alert-center')).toBeVisible();
    await page.keyboard.press('Escape');

    // A side sheet hides the flyout and stays clear of the minimap and task bar.
    await page.getByTestId('task-finance').click();
    const sheet = await page.getByTestId('sheet-finance').boundingBox();
    const map = await page.getByTestId('minimap').boundingBox();
    const task = await page.getByTestId('task-bar').boundingBox();
    expect(sheet && map && sheet.x + sheet.width <= map.x).toBe(true);
    expect(sheet && task && sheet.y + sheet.height <= task.y).toBe(true);
    expect(errors).toEqual([]);
  });
}

for (const [w, h] of [
  [1280, 720],
  [1440, 900],
  [1920, 1080],
] as const) {
  test(`right panel Select and Edit modes stay in their zone at ${w} by ${h}`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.setViewportSize({ width: w, height: h });
    await startNewGame(page);
    await page.evaluate(() => {
      const site = window.__store?.getState().site;
      if (!site) return;
      const ids = new Set<number>();
      for (let y = 4880; y <= 5640; y += 10) for (let x = 2880; x <= 5720; x += 10) ids.add(site.parcelId[Math.floor(y / 10) * 800 + Math.floor(x / 10)]);
      window.__send?.({ type: 'buyParcels', ids: [...ids].filter((id) => site.parcelType[id] !== 6) });
    });
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      window.__send?.({ type: 'buildRunway', x: 3000, y: 5000, headingDeg: 90, lengthM: 1500, code: 'C', approach: 'precision', surface: 'asphalt', tier: 1 });
      window.__send?.({ type: 'buildParallelTaxiway', runwayId: 1, side: 'right', offsetM: 190, code: 'C', connectors: 2, surface: 'asphalt', tier: 1 });
    });
    await expect.poll(() => page.evaluate(() => window.__store?.getState().airfield.taxiways.length ?? 0)).toBeGreaterThan(0);
    await page.evaluate(() => {
      const c = window.__renderer?.camera;
      if (c) {
        c.x = 3750;
        c.y = 5100;
        c.zoom = 0.4;
        c.rotation = 0;
      }
    });
    const box = await page.getByTestId('map').boundingBox();
    if (!box) throw new Error('no map');
    const at = async (wx: number, wy: number): Promise<void> => {
      const p = await page.evaluate(
        ([x, y]) => {
          const out = { x: 0, y: 0 };
          window.__renderer?.camera.worldToScreen(x, y, out);
          return out;
        },
        [wx, wy],
      );
      await page.mouse.click(box.x + p.x, box.y + p.y);
    };
    await at(3700, 5000);
    await expect(page.getByTestId('object-panel')).toBeVisible();
    await expectApart(page, 'runway select');
    await page.getByTestId('select-edit').click();
    await expect(page.getByTestId('edit-panel')).toBeVisible();
    await expectApart(page, 'runway edit');
    await page.getByTestId('edit-panel').getByRole('button', { name: 'Close edit' }).click();
    await expect(page.getByTestId('edit-panel')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await at(3700, 5190);
    await expect(page.getByTestId('object-panel')).toBeVisible();
    await expectApart(page, 'taxiway select');
    await page.getByTestId('select-edit').click();
    await expect(page.getByTestId('taxiway-upgrade')).toBeVisible();
    await expectApart(page, 'taxiway edit');
    expect(errors).toEqual([]);
  });
}

/** The top bar and the task bar hold their content at a raised scale, and the top bar zone grows with it. */
for (const [w, h, scale] of [
  [1440, 900, 150],
  [1280, 720, 125],
] as const) {
  test(`top bar and task bar fit their content at ${w} by ${h} with UI scale ${scale}`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.addInitScript((pct: number) => localStorage.setItem('airfield.uiScale', String(pct)), scale);
    await page.setViewportSize({ width: w, height: h });
    await startNewGame(page);
    for (const id of ['top-bar', 'task-bar']) {
      const fit = await page.getByTestId(id).evaluate((el) => ({
        sw: el.scrollWidth,
        cw: el.clientWidth,
        sh: el.scrollHeight,
        ch: el.clientHeight,
      }));
      expect(fit.sw, `${id} content width`).toBeLessThanOrEqual(fit.cw + 1);
      expect(fit.sh, `${id} content height`).toBeLessThanOrEqual(fit.ch + 1);
    }
    const scaledBox = await page.getByTestId('top-bar').boundingBox();
    await page.evaluate(() => document.documentElement.style.setProperty('--ui', '1'));
    const baseBox = await page.getByTestId('top-bar').boundingBox();
    expect(scaledBox && baseBox && scaledBox.height > baseBox.height).toBe(true);
    expect(errors).toEqual([]);
  });
}
