# AUD-09: 350 KB Bundle Code Splitting, Zustand Reactivity and UI List Virtualization

## Goal
Bring the initial production JS bundle from 768.93 KB gzip down under the 350 KB gzip budget, stop 20 Hz whole-tree UI re-renders, virtualize long lists, and eliminate layout thrashing during sheet drags.

## Read first
* `CLAUDE.md`, `docs/PERFORMANCE.md` (sections 1, 6, 7), `docs/BROWSER.md` (section 3)
* `vite.config.ts`, `scripts/inline.ts`, `.github/workflows/ci.yml`
* `src/ui/main.tsx`, `src/ui/App.tsx`, `src/ui/{TopBar,TaskBar,ParcelPanel,ToolRail,BuildMenu,BuildPanel,ContextBar,ToolOptions,MapFeedback,AreaBulldoze,Sheets,Planner,ObjectPanel,Menu,AlertCenter,Minimap,Wizard}.tsx`
* `src/render/bake/bakeWorker.ts`, `src/render/sprites/fixtureKit.ts`

## Requirements
1. **Production code splitting under 350 KB gzip (`vite.config.ts`, `main.tsx`, `App.tsx`, `bakeWorker.ts`):**
   * Gate `inlineDynamicImports: true` (and inline worker bundling) behind `process.env.OFFLINE === '1'` for `npm run build:offline` only; use standard code-split chunks and module workers for `npm run build` (and switch off the Vite 8 deprecation warning).
   * Lazy-load `Menu`, `Wizard`, `Sheets`, `Planner`, `KitPage`, and `FixturesPage` via dynamic `import()` (never bundle dev-only kit/fixtures pages into the initial chunk).
   * Load only the fixture sprite packs actually referenced by placed fixtures/props in `bakeWorker.ts:39` instead of eagerly fetching all 14 packs when any terminal exists.
   * Add a bundle-size check in CI failing if the initial JS entry chunk exceeds 350 KB gzip.
2. **Zustand granular selectors (`App.tsx` + 10 HUD components):**
   * Replace every parameterless `useGameStore()` and `useToolStore()` call (`App`, `TopBar`, `TaskBar`, `ParcelPanel`, `ToolRail`, `BuildMenu`, `BuildPanel`, `ContextBar`, `ToolOptions`, `MapFeedback`, `AreaBulldoze`) with primitive selectors or `useShallow`.
   * Stabilize `App.tsx` callback props (`send`, `onUndo`, `onRedo`, `onSkip`, `onJump`) with `useCallback` and move renderer sync effects to `useGameStore.subscribe(...)` so `App` does not re-render on perf ticks or pointer moves.
3. **List virtualization and UI DOM performance:**
   * Add a lightweight fixed-row virtualized list component (`src/ui/VirtualList.tsx`) and use it for `FlightsSheet` (also fix index `key={i}` at `Sheets.tsx:693`), `StandsSheet`, `PlannerSheet`, `TenantsSheet`, `Menu` saves, and `AlertCenter`.
   * Pre-index `spans` by `standId` in `StandsSheet` (`useMemo`, eliminating `O(stands * flights * spans)` `rowFault`), share `planArea` between `AreaBulldoze` and `MapFeedback`, and memoize `standsReached`/`taxiLanes`/`prevailingWind`/`AIRCRAFT.filter` in `ObjectPanel` and `TopBar`.
   * Fix `pointermove` layout thrashing in `StandsSheet` (`Sheets.tsx:473`) and `PlannerSheet` (`Planner.tsx:195`): cache row bounding rects on `pointerdown` (refresh on scroll), RAF-throttle DOM transform writes, and skip `setDrop` in `PlannerSheet` when `(row, minute)` is unchanged.
   * Dirty-check camera/owner state before redrawing in `Minimap.tsx:125-149` (and reuse a module-level `corners` tuple); debounce `onPreview` by 150 to 200 ms in `Wizard.tsx:141-143`.

## Acceptance criteria
* `npm run build` initial JS chunk is under **350 KB gzip**; `npm run build:offline` still produces a working self-contained HTML file.
* `npm run verify -- quick` and `e2e/offline.spec.ts` pass.
