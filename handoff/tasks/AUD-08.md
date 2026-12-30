# AUD-08: Worker Transferables, Fast Saves and Canvas 2D Frame Performance

## Goal
Eliminate large structured clones across the worker boundary, hit the `< 500 ms` save / `< 1.5 s` load budget at 100 000 passengers, and bring dynamic Canvas 2D rendering inside `< 3 / 7 / 12 ms` with zero per-frame allocations.

## Read first
* `CLAUDE.md`, `docs/PERFORMANCE.md` (sections 1, 3, 4, 5)
* `src/worker/sim.ts`, `src/sim/sim.ts`, `src/sim/save/pack.ts`
* `src/render/{renderer,people,peopleSelect,peoplePack,zoneOverlay,bagOverlay,overlay,terrain,feedbackPaint}.ts`
* `src/render/bake/bakeWorker.ts`, `src/render/sprites/{fixtureSprite,aircraftSprite,peopleAtlas}.ts`, `src/render/markings/{airfieldPaint,roadPaint,standPaint,standLayout}.ts`

## Requirements
1. **Worker transferables and decoupled undo (`src/worker/sim.ts`, `src/sim/sim.ts`):**
   * Pass all freshly sliced `.buffer`s in the `transfer` list of `scope.postMessage` for `overlayData` (`worker/sim.ts:121`) and `terminals` (`worker/sim.ts:81`).
   * Decouple `{ canUndo, canRedo }` into its own tiny message so terminal prop/floor/wall edits stop structured-cloning the entire `airfield.data` (`sim.ts:908-917`).
   * Flush `sim.pending` before `serialize()` on `case 'save'` (`worker/sim.ts:282-284`).
   * Optimize 100k-passenger save/load speed (compact active slots or binary transferable `Uint8Array` / resumable chunking) so saving a large airport finishes under 500 ms and loading under 1.5 s.
2. **People culling and cohort cleanup (`src/render/people.ts`, `peopleSelect.ts`, `peoplePack.ts`, `peopleAtlas.ts`):**
   * Cull snapshot people against viewport `[x0, y0, x1, y1]` FIRST into a preallocated `Uint16Array`, then select top-`cap` nearest only when `visibleCount > cap` (using partial quickselect or distance buckets instead of sorting all 20 000 entries every frame).
   * Fold `people.ts:100-105` transforms into `setTransform` and draw shadows in a first pass so shadows never draw over bodies.
   * Replace dead multi-member cohort packing in `peoplePack.ts` and `GROUP_SLOTS` buffers in `people.ts` with direct single-passenger recipe + offset lookup.
3. **Eliminate chunk/ghost bake waste:**
   * Fix `paintTerminal` (`airfieldPaint.ts:1251,1274`) baking every kit fixture twice (`layer='all'` + `'base'`) by replacing the null check with a pure `hasKitSprite(f, level, tier)` metadata lookup.
   * Cache `standLayout` in `WeakMap<StandFork, StandLayout>` and share `aircraftSprite.ts`'s `geometryCache` (`standPaint.ts:201`, `standLayout.ts:58-76`).
   * Memoize road ghost geometry/graph by `(af, preview.roads)` reference pair (`airfieldPaint.ts:748`, `roadPaint.ts:46,189`).
   * Reuse scratch `OffscreenCanvas` and `ImageData` per chunk pixel size in `bakeWorker.ts:41` and `terrain.ts:70`.
   * Replace `fixtureSprite.ts:386` full `cache.clear()` with LRU eviction (zeroing evicted canvases `w = h = 0`) and bound `patternsByPpm`/`pathByData`.
4. **Zero-allocation frame loop and batching (`renderer.ts`, `zoneOverlay.ts`, `bagOverlay.ts`, `overlay.ts`, `feedbackPaint.ts`):**
   * Cache static `zoneOverlay` geometry and `density` grid onto offscreen canvases updated only on data/toggle change; batch `bagOverlay` chevrons into single paths per color.
   * Eliminate per-frame allocations: scalar args for `ParcelOverlay.draw` (no `{ a..f }` object at `renderer.ts:555`), plain `for` loop in `peopleTierForZoom` (no `forEach`), cached font strings per DPR, `NO_DASH` and scratch dash arrays, `switch` in `zoneSolid()`, precomputed `withAlpha` colors, and cached label bitmaps (replacing per-frame `ctx.measureText` at `renderer.ts:1011..1463`).
   * Annotate `Renderer.render` and `People.draw` with `// hot`.
   * Group vehicle draws by `vehicleKind` (10 kinds) and aircraft draws by `(type, livery)` per `docs/PERFORMANCE.md` section 5.

## Acceptance criteria
* `npm run verify -- quick` passes with `Renderer.render` and `People.draw` clean under `no-hot-allocation`.
* Large-airport save benchmark completes under 500 ms and load under 1.5 s; dynamic frame time stays under budget.
