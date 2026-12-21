# AUD-12: Pure Structural Refactor of UI Monoliths, E2E Hardening and Docs Sync

## Goal
Dismantle the 3 450-line `ToolController` and remaining large UI monoliths, eliminate flaky E2E sleeps and missing test assertions, add the missing visual/frame-time Playwright smoke tests, and refresh `handoff/CODEBASE.md` (Claude finding).

## Read first
* `CLAUDE.md`, `docs/BROWSER.md` (section 10), `handoff/CODEBASE.md`
* `src/ui/tools/controller.ts` (3 450 L), `src/ui/ObjectPanel.tsx` (1 083 L), `src/ui/Sheets.tsx` (765 L), `src/ui/BuildMenu.tsx` (711 L)
* `e2e/*.spec.ts`, `e2e/helpers.ts`

## Requirements
1. **Split `src/ui/tools/controller.ts` (3 450 L):**
   * Introduce a clean `ToolHandler` interface and split into domain tool modules under `src/ui/tools/`: `runwayTool.ts`, `taxiTool.ts`, `apronTool.ts`, `standTool.ts`, `groundTool.ts`, `terminalTool.ts`, `queueLineTool.ts`, `demolishTool.ts`, and `selectTool.ts`.
   * Reduce `controller.ts` to a ~250-line coordinator owning shared snap/grid/cursor state and delegation.
2. **Split remaining UI monoliths:**
   * Split `src/ui/ObjectPanel.tsx` into `src/ui/inspectors/*.tsx`.
   * Split `src/ui/Sheets.tsx` into one file per sheet under `src/ui/sheets/` (improving code splitting from `AUD-09`).
   * Split `src/ui/BuildMenu.tsx` catalog definitions (`src/ui/buildCatalog.ts`) from view rendering.
3. **E2E test hardening (`e2e/*.spec.ts`):**
   * Replace fixed `waitForTimeout` sleeps (`e2e/smoke.spec.ts`, `helpers.ts`, `layout.spec.ts`, `terminal.spec.ts`) with deterministic `expect.poll` checks on `chunksReady`, store ticks, or DOM state.
   * Add the missing refusal/explanation assertion at `e2e/terminal.spec.ts:77-81`.
   * Deduplicate the 5 copies of `worldToScreen`/parcel purchase helpers into `e2e/helpers.ts`.
   * Add Playwright visual regression smoke (aircraft lineup / stand templates / people atlas) and Chromium `< 16 ms` frame-time smoke per `docs/BROWSER.md` section 10.
4. **Documentation sync:**
   * Update `handoff/CODEBASE.md` so its `src/ui`, `src/sim`, and `src/render` tables accurately reflect the current ~52 UI files and all newly split modules.
   * Record all Phase 7 architectural decisions in `docs/ARCHITECTURE.md` section 12.

## Acceptance criteria
* Full `npm run verify` passes.
* 3-engine Playwright `e2e` suite passes with zero fixed `waitForTimeout` sleeps.
* `handoff/CODEBASE.md` matches the repository layout.
