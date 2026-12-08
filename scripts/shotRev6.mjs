#!/usr/bin/env node
// Runs every scenario in handoff/scenarios/rev6/ through scripts/shot.mjs into shots/rev6/, then writes
// shots/rev6/index.html: one row per render, the reference image from docs/art/ui_rev6/ on the left and
// the game shots of that scenario on the right.
// Needs the dev server: run `npm run dev` in another terminal first (http://localhost:5173).
// Usage: npm run shot:rev6      Set PW_CHROMIUM_PATH to use an installed Chromium.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const scenarioDir = 'handoff/scenarios/rev6';
const outDir = 'shots/rev6';
const names = readdirSync(scenarioDir)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => f.replace(/\.json$/, ''));
mkdirSync(outDir, { recursive: true });

let failed = 0;
for (const name of names) {
  const run = spawnSync('node', ['scripts/shot.mjs', join(scenarioDir, `${name}.json`), outDir], { stdio: 'inherit', env: process.env });
  if (run.status !== 0) {
    failed++;
    console.error(`scenario ${name} failed`);
  }
}

const rows = names
  .map((name) => {
    const shots = readdirSync(outDir)
      .filter((f) => f.startsWith(`${name}-`) && f.endsWith('.png'))
      .sort();
    const right = shots.map((f) => `<figure><img src="${f}" alt="${f}"><figcaption>${f}</figcaption></figure>`).join('\n');
    return `<section><h2>${name}</h2><div class="row">
<figure><img src="../../docs/art/ui_rev6/${name}.png" alt="reference ${name}"><figcaption>reference: ${name}.png</figcaption></figure>
<div>${right || '<p>no shot</p>'}</div>
</div></section>`;
  })
  .join('\n');
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Revision 6 compare</title>
<style>body{font:14px sans-serif;margin:16px;background:#eee}.row{display:flex;gap:16px;align-items:flex-start}.row>*{flex:1;min-width:0}img{max-width:50%;height:auto;border:1px solid #999}figure{margin:0 0 12px}figcaption{font-size:12px;color:#444}</style>
</head><body><h1>Revision 6 compare</h1>
${rows}
</body></html>
`;
writeFileSync(join(outDir, 'index.html'), html);
console.log(`saved ${join(outDir, 'index.html')}`);
process.exit(failed > 0 ? 1 : 0);
