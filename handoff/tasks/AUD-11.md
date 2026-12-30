# AUD-11: Pure Structural Refactor of Sim and Render Monoliths

## Goal
Dismantle the 5 largest sim and render God-files into clean, single-responsibility modules under ~600 to 800 lines each with **zero gameplay or visual behavior change** (verified by bit-identical replay and save hashes).

## Read first
* `CLAUDE.md` (Repo layout, especially planned `src/sim/finance/`)
* `src/sim/business/business.ts` (2 201 L), `src/sim/ops/traffic.ts` (3 213 L), `src/sim/passengers/journeys.ts` (2 704 L)
* `src/render/renderer.ts` (1 740 L), `src/render/markings/airfieldPaint.ts` (1 334 L)

## Requirements
1. **Split `src/sim/business/business.ts`:**
   * Extract `src/sim/finance/` (`ledger.ts`, `loans.ts`, `fuel.ts`, daily financial close, matching `CLAUDE.md` layout).
   * Extract `src/sim/terminal/terminalStore.ts` (grids, walkGraphs, serviceNodes, props, queueLines, fixtureWorks, legacy grid conversions).
   * Keep `Business` as a focused coordinator (~500 lines) owning airlines/rating/snapshot payloads.
2. **Split `src/sim/ops/traffic.ts`:**
   * Extract cohesive modules under `src/sim/ops/traffic/` (or sibling files): `flightSchedule.ts` (booking/GA/ETA/diverts), `atc.ts` (runway reservations/tower movement budget/weather), `groundControl.ts` (routing/blocks/junction priority/kinematics), and `deadlock.ts` (cycle detection/tow-back).
3. **Split `src/sim/passengers/journeys.ts`:**
   * Extract `journeyStages.ts` (departure/arrival stage transitions), `journeyDwell.ts` (seating/airside dwell/needs/visits), and `journeySnapshot.ts` (snapshot/save/hash) while keeping the shared SoA typed arrays cleanly accessible with zero indirection overhead in hot loops.
4. **Split `src/render/renderer.ts` and `src/render/markings/airfieldPaint.ts`:**
   * Split `renderer.ts` into `chunkLayer.ts`, `overlayPaint.ts`, `ghostPaint.ts`, and `entityPaint.ts`, leaving `Renderer` as a ~250-line frame orchestrator.
   * Split `airfieldPaint.ts` into `runwayPaint.ts`, `terminalPaint.ts`, and `airfieldPaint.ts`.

## Acceptance criteria
* Pure refactor: record baseline determinism and save hashes before starting; every hash matches bit-for-bit after the split.
* Full `npm run verify` passes with zero stress regressions.
