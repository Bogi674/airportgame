# AUD-01: CI Guardrails, Shared Determinism Rules, Strict Schemas and Fast Test Loop

## Goal
Close every automated enforcement blind spot before editing gameplay code so CI and `npm run verify -- quick` catch type errors, hard rule breaches, duplicate JSON keys, and invalid data files automatically and run quickly.

## Read first
* `CLAUDE.md`, `handoff/PITFALLS.md` (#7, #10, #11)
* `.github/workflows/ci.yml`, `scripts/verify.sh`, `scripts/rules-check.mjs`, `eslint.config.js`
* `src/shared/airfield.ts`, `src/shared/towerGeom.ts`, `src/shared/pavement/snap.ts`, `src/shared/turnPad.ts`, `src/sim/ops/traffic.ts` (`placeOnRunway`)
* `src/data/aircraft.ts`, `src/data/schemas/business.ts`, `src/data/schemas/{turnarounds,gse,baggage,market,airfield}.ts`
* `tests/data.test.ts`, `tests/walkRebuild.test.ts`, `tests/site.test.ts`

## Requirements
1. **CI and verify parity:**
   * Add `npx tsc --noEmit -p .` and `node scripts/rules-check.mjs --all` to `.github/workflows/ci.yml`.
   * Update `scripts/verify.sh` line 16 to run `node scripts/rules-check.mjs --all`.
2. **Hard rule enforcement for `src/shared/` and JSON keys:**
   * Extend `scripts/rules-check.mjs` (lines 40, 63 to 70) and `eslint.config.js` (lines 52 to 65) so `src/shared/**` is checked for `Math.random`, `Date.now`, `performance.now`, `new Date`, DOM globals, and `Math.sin`/`cos`/`tan`/`atan2`/`asin`/`acos`.
   * Add a duplicate JSON key check in `scripts/rules-check.mjs` covering `src/ui/strings/en.json` and `src/data/*.json` (note: fix any duplicate keys in `en.json` or coordinate if `AUD-06` is later; fix `ghost.exit` and `hud.aircraft` right away if the new check flags them so CI stays green).
3. **Fix native trig and stand-box collision in `src/shared/`:**
   * Switch `compassVector` (`src/shared/airfield.ts:290-293`) to `sinLut`/`cosLut` and remove the per-tick `{ x, y }` object allocation in `Traffic.placeOnRunway` (`src/sim/ops/traffic.ts:1393-1409`).
   * Rewrite `insideStand` (`src/shared/towerGeom.ts:16-25`) to use `pointInPolygon(x, y, standBox(s, standSlot(s.size)))` so it uses deterministic LUTs and checks the true stand box `[slot.near, slot.far]` instead of centering on the nose stop `(s.x, s.y)`.
   * Replace `Math.atan2` in `src/shared/pavement/snap.ts:127-129` with `atan2Det`, and convert `src/shared/turnPad.ts:85-110` to LUTs (or move render-only `padCurve` under `src/render/`).
4. **Strict zod validation across `src/data/`:**
   * Add strict zod schemas for `wake.json` and `spriteBases` in `src/data/aircraft.ts` (replacing raw `as` casts at lines 111 and 183, and removing `.passthrough()` at line 44). Verify every aircraft's `sprite.base` key exists in `SPRITE_BASES`.
   * Handle wake category `'J'` in `wakeFromMtow()` (`src/data/aircraft.ts:62-66`).
   * Convert all `z.object(...)` calls in `src/data/schemas/business.ts` to `z.strictObject(...)`.
   * Add cross-field `.superRefine()` and referential checks in `turnarounds.ts` (valid `gse.json` kind and DAG `after`), `gse.ts` (unique ids, valid `towedBy`), `baggage.ts` (valid `defaultSize` and footprint bounds), `market.ts` (min/max ordering and ascending `stars.cuts`), and `airfield.ts` (nonnegative/positive constraints on `perCode`/`perApproach`).
   * Expand `tests/data.test.ts` to test missing/unknown keys across all 20+ data JSON files.
5. **Fast, non-flaky test suite:**
   * Remove load-flaky wall-clock budget assertion from `tests/walkRebuild.test.ts` (keep structural correctness assertions in unit test; timing belongs in `scripts/stress.ts`).
   * Split the 500-seed fairness loop in `tests/site.test.ts:111` into an npm script `test:slow` and keep ~20 seeds in default `npm run test`.

## Acceptance criteria
* `node scripts/rules-check.mjs --all`, `npx tsc --noEmit -p .`, `npm run lint`, and `npm run test` all pass.
* Default `npm run test` completes quickly (under ~30 s) with zero flaky timing failures.
* Unit test verifies `towerGeom` rejects overlaps across the full stand box `[slot.near, slot.far]` and `rules-check.mjs` rejects native trig in `src/shared/`.
