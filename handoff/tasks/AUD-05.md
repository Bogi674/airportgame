# AUD-05: Rendering Blockers, Bake Worker and Visual Fixes

## Goal
Fix `QualityGovernor` timing, close-zoom aircraft `sharpSprites` cache thrash, uninterpolated staff/crew, bake worker queue/error hangs, `OffscreenCanvas` fallback crashes, and visual marking bugs.

## Read first
* `CLAUDE.md`, `docs/PERFORMANCE.md` (section 5), `handoff/PITFALLS.md` (#14, #15, #16)
* `src/render/renderer.ts`, `src/render/quality.ts`, `src/render/peopleMotion.ts`, `src/render/sprites/peopleAtlas.ts`
* `src/render/bake/bakeWorker.ts`, `src/render/bake/chunkBaker.ts`, `src/render/chunks.ts`
* `src/render/sprites/fixtureSprite.ts`, `src/render/sprites/fixtureKit.ts`
* `src/render/markings/{airfieldPaint,taxiPlan,terminalRoof}.ts`, `src/render/zoneOverlay.ts`

## Requirements
1. **`QualityGovernor` (`src/render/renderer.ts:537-539`, `src/render/quality.ts`):**
   * Measure actual render CPU duration (`performance.now() - t0` at end of `render()`) and pass `workMs` to `governor.frame(workMs, t0)`.
   * Reset timing state on `visibilitychange` so tab switches never spike the window.
   * Call `applyQuality()` in `Renderer` constructor, pass `governor.level` into `vehicleBakePpm`, and align people caps / overlay resolution scaling with `docs/PERFORMANCE.md`.
2. **Viewport culling and draw correctness (`src/render/renderer.ts`):**
   * Compute `this.camera.visibleBounds(this.bounds)` once per frame in `render()`.
   * Cull aircraft in `drawAircraft` (`L1564-1618`) against `this.bounds` expanded by `maxDim / 2 + SPRITES.padM` BEFORE calling `cache.get()` (eliminates 6-entry `sharpSprites` thrash at close zoom).
   * Guard aircraft slot reuse by checking `prev.aircraftType[pi] === curr.aircraftType[i] && prev.aircraftLivery[pi] === curr.aircraftLivery[i]` alongside `id`.
   * Move `drawFlags` after `drawAircraft` using interpolated positions; fix dead `pendingOwner` branch in `setSite` (`L294-300`); dispose `sprites`, `sharpSprites`, `people`, and `overlay` in `Renderer.dispose()`.
3. **Staff and apron crew interpolation (`src/render/peopleMotion.ts`, `src/render/sprites/peopleAtlas.ts`):**
   * Remap `id >= STAFF_ID_BASE` (`1 << 30`) into a compact tail region of `slot`/`stamp` (`paxCap + (id - STAFF_ID_BASE)`, sized for `STAFF.capacity + MAX_AIRCRAFT * 8`) so all walking staff and apron crew interpolate smoothly.
   * Pass `zoom * dpr` (not CSS `zoom`) to `peopleTierForZoom` so people stay sharp on 2x DPR displays.
4. **Bake worker robustness and `OffscreenCanvas` fallback (`bakeWorker.ts`, `chunkBaker.ts`, `chunks.ts`, `fixtureSprite.ts`, `fixtureKit.ts`):**
   * Add a monotonic `gen` counter to `ToBakeMessage`/`FromBakeMessage` and `ChunkEntry` (bumped on site/airfield/terminals/owner changes).
   * Replace concurrent `async onmessage` bakes in `bakeWorker.ts` with an explicit cancelable queue so evicted/stale chunks are skipped immediately and stale deliveries never overwrite fresh `pending` chunks.
   * Handle `msg.type === 'error'` and `worker.onerror` in `WorkerBaker` (clear `pending` and fall back safely).
   * Clear and deduplicate `MainThreadBaker.queue` on `setSite`/`setAirfield` and retain `owner`.
   * Replace unconditional `new OffscreenCanvas(...)` in `fixtureSprite.ts` (`L76, 328, 371`) with an `OffscreenCanvas | HTMLCanvasElement` factory so `MainThreadBaker` works without `OffscreenCanvas`.
   * Evict rejected promises from `packLoads` in `fixtureKit.ts:52-64` (and reset `overheadKitLoaded`/`ghostKitRequested` on rejection) so transient network failures can retry.
5. **Visual marking and overlay correctness:**
   * Store `{ pts, color }` per patch on `plan.patches` (`taxiPlan.ts`, `airfieldPaint.ts:429`) so mixed-surface runway fillets use their own taxiway surface color.
   * Use `PAINT.taxiway.edgeLineInsetsM` (`[0.25, 0.95]`) instead of hardcoded `[0.45, 0.8]` and pass `outlined: c.surface === 'concrete'` in `taxiPlan.ts:85,566`.
   * Register `badgeCenter(b)` in `shownBreaches` (`zoneOverlay.ts:223-224`) so breach badges never overlap offset transition badges.
   * Use `apronContains` (respecting apron holes) in `terminalRoof.ts:46`.

## Acceptance criteria
* Unit tests verify `QualityGovernor` recovery on 60 Hz frames, `PeopleMotion` interpolation for staff and crew IDs (`>= 1 << 30`), `ChunkCache` generation filtering and error clearing, and `drawAircraft` viewport culling.
* `npm run verify -- quick` and Playwright visual tests (`standScenes`, `rampStubs`) pass.
