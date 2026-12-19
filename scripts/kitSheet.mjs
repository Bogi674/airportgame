#!/usr/bin/env node
// Acceptance shot of the terminal asset kit (docs/TERMINAL_FIXTURES.md section 11.4 rule 8, backlog T73).
// Bakes every asset of src/data/fixtures/catalog.json with the game's own baker at tier 3, rotation 0, lays them
// out by category with their ids, and writes shots/kit/kit.png plus shots/kit/index.html, which shows the shot
// next to docs/art/fixture_catalog.png for a side by side check.
// Needs the dev server: run `npm run dev` in another terminal first (http://localhost:5173).
// Usage: npm run shot:kit [outDir]      Set PW_CHROMIUM_PATH to use an installed Chromium.
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const outDir = process.argv[2] ?? 'shots/kit';
const url = process.env.SHOT_URL ?? 'http://localhost:5173/';
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
try {
  await page.goto(url);
} catch {
  console.error(`Cannot open ${url}. Start the dev server with npm run dev first.`);
  await browser.close();
  process.exit(2);
}

const result = await page.evaluate(async () => {
  // Vite serves the source modules, so the shot uses exactly the baker the game ships.
  const kit = await import('/src/render/sprites/fixtureKit.ts');
  const sprite = await import('/src/render/sprites/fixtureSprite.ts');
  const catalog = (await import('/src/data/fixtures/catalog.json')).default;
  await kit.ensurePacks(kit.KIT_CATEGORIES);

  const PPM = 40;
  const TIER = 3;
  const WIDTH = 2400;
  const GAP = 16;
  const LABEL = 14;
  const HEADER = 30;
  const byCat = new Map();
  for (const a of catalog.assets) {
    if (!byCat.has(a.category)) byCat.set(a.category, []);
    byCat.get(a.category).push(a);
  }

  // First pass: place every sprite in rows, wrapping at the sheet width, so the canvas height is known.
  const items = [];
  const heads = [];
  const missing = [];
  let y = GAP;
  for (const cat of catalog.categories) {
    const list = byCat.get(cat.id) ?? [];
    if (list.length === 0) continue;
    heads.push({ text: `${cat.name} (${list.length})`, y });
    y += HEADER;
    let x = GAP;
    let rowH = 0;
    for (const a of list) {
      const s = sprite.bakeFixture(a.id, TIER, 0, PPM, null);
      if (s === null) {
        missing.push(a.id);
        continue;
      }
      const w = Math.max(s.canvas.width, 120);
      if (x + w > WIDTH - GAP) {
        x = GAP;
        y += rowH + LABEL + GAP;
        rowH = 0;
      }
      items.push({ id: a.id, s, x, y, w });
      x += w + GAP;
      rowH = Math.max(rowH, s.canvas.height);
    }
    y += rowH + LABEL + 2 * GAP;
  }

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = y;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#e9edf2';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#1b2430';
  ctx.font = 'bold 18px sans-serif';
  ctx.textBaseline = 'top';
  for (const h of heads) ctx.fillText(h.text, GAP, h.y + 4);
  ctx.font = '11px monospace';
  for (const it of items) {
    ctx.drawImage(it.s.canvas, it.x + (it.w - it.s.canvas.width) / 2, it.y);
    ctx.fillText(it.id, it.x, it.y + it.s.canvas.height + 2, it.w);
  }
  return { png: canvas.toDataURL('image/png'), count: items.length, total: catalog.assets.length, missing };
});

const pngPath = join(outDir, 'kit.png');
writeFileSync(pngPath, Buffer.from(result.png.split(',')[1], 'base64'));
const ref = relative(resolve(outDir), resolve('docs/art/fixture_catalog.png'));
writeFileSync(
  join(outDir, 'index.html'),
  `<!doctype html><meta charset="utf-8"><title>Kit acceptance</title>
<style>body{margin:0;font:14px sans-serif;display:flex;gap:16px;padding:16px}figure{margin:0;flex:1}img{width:100%;border:1px solid #ccc}</style>
<figure><figcaption>Reference: docs/art/fixture_catalog.png</figcaption><img src="${ref}"></figure>
<figure><figcaption>Game baker, tier 3: ${result.count} of ${result.total} assets</figcaption><img src="kit.png"></figure>
`,
);
console.log(`saved ${pngPath}: ${result.count} of ${result.total} assets baked`);
if (result.missing.length > 0) console.error(`not baked: ${result.missing.join(', ')}`);
console.log(`page errors: ${errors.length === 0 ? 'none' : errors.join(' | ')}`);
await browser.close();
if (result.missing.length > 0 || errors.length > 0) process.exit(1);
