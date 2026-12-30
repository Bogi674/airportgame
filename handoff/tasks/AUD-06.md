# AUD-06: UI Interaction Blockers, Tool/Sim Validation Parity, Error Boundary and Save Storage

## Goal
Fix every broken UI input/control/string bug, align ghost previews with sim validation/pricing, add a Preact Error Boundary, and harden IndexedDB save storage (including Claude's finding that `listSaves()` reads every full save blob).

## Read first
* `CLAUDE.md`, `docs/BROWSER.md` (sections 6, 7, 9), `handoff/PITFALLS.md` (#10, #13)
* `src/ui/MapView.tsx`, `src/ui/App.tsx`, `src/ui/Minimap.tsx`, `src/ui/ObjectPanel.tsx`, `src/ui/BuildPanel.tsx`, `src/ui/PauseMenu.tsx`, `src/ui/DemolishConfirm.tsx`, `src/ui/Planner.tsx`, `src/ui/AreaBulldoze.tsx`, `src/ui/ConfirmPopup.tsx`, `src/ui/Menu.tsx`, `src/ui/CrashPanel.tsx`
* `src/ui/tools/controller.ts`, `src/ui/tools/demolishPlans.ts`, `src/ui/saves.ts`, `src/ui/theme.ts`, `src/ui/theme.css`, `src/ui/format.ts`, `src/ui/strings/en.json`

## Requirements
1. **Global keyboard, pointer and modal hierarchy:**
   * Guard `MapView` `onKeyDown` (`MapView.tsx:135-142`) on `screen === 'game' && !pauseOpen && !sheet && !demolishPending`, ignore `Enter`/`Space` on interactive targets (`BUTTON`, `A`, `[role="button"]`, `SUMMARY`), and return `false` from `controller.key()` on `Enter` when no confirmable gesture is active.
   * Add a `window` `blur` listener in `MapView.tsx` resetting `spaceHeld`, `altHeld`, and active drag flags; bind `pointercancel` to a cancel handler (calling `controller.cancel()`, never `onUp`).
   * Centralize `Escape` dispatch priority (`DemolishConfirm` > `PauseMenu` subview > `PauseMenu` > `Popover` > `Sheet` drag > `Sheet` > `AlertCenter` > `OverlayMenu` > `SkipDay` > `ToolController` > `Pause`), reset `PauseMenu` `view` to `'main'` when closed, and add `onPointerCancel` + `Escape` to `PlannerSheet`.
   * Gate `R` (`controller.ts:1344-1366`), `P`, and `0` to `4` (`App.tsx:445-463`) on `!e.ctrlKey && !e.metaKey && !e.altKey` so `Ctrl+R`/`Cmd+R` reloads normally.
2. **Broken UI controls, strings and CSS:**
   * Add `mode` to `Minimap.tsx:181` `useEffect` dependency array (or hide canvas via CSS and pause RAF) so hiding and re-showing the minimap never leaves a blank canvas or leaked RAF loop.
   * Fix `TaxiwayUpgrade` (`ObjectPanel.tsx:113-175`) to include `code !== x.code` in `changed` and include `widthCost`; fix `RunwayUpgrade` (`ObjectPanel.tsx:235-303`) paved/unpaved transition order, approach reset, and `r.works !== undefined` disable.
   * Fix duplicate JSON keys in `src/ui/strings/en.json`: rename line 664 `"ghost.exit"` to `"ghost.zoneExit"` (update `controller.ts:3248`) and remove duplicate `"hud.aircraft"` at line 919. Move hardcoded English strings (`Sheets.tsx:69,743`, `Toasts.tsx:27`, `App.tsx:217`, `saves.ts:104`) into `en.json`.
   * Fix `controller.ts`: snap endpoint `p` in `runwayGeometry` (remove dead identical ternary at `L1502`), fix `removeWall` preview (`L3132`), disable/hide `BuildPanel` "Place (Enter)" when no confirmable gesture is active, clear all gesture/store fields in `controller.reset()`, `startGame`, and `setSite`.
   * Fix `demolishPlans.ts:303-310,348`: classify `WALL.Glass` as `'walls'` and protect all cells overlapped by `propRect(p)` for kept props; display rotated box dimensions (`boxFrame(box)`) in `AreaBulldoze.tsx:27-28`.
   * Fix `reducedMotion` (`theme.ts`, `App.tsx`) to sync `document.documentElement.dataset.motion = 'reduced'` and react live; move auto-dismiss timeout scheduling into `gameStore.pushAlert` (fixing 3 sticky alert sites); clamp `ConfirmPopup` to right/bottom viewport edges; fix `BuildPanel` 15° heading display, `Menu.tsx` file-input `.value = ''` reset, `format.ts` negative `compassName`, `Sheets.tsx` `TABS` missing `'staff'`/`'tenants'`, `theme.css` `:where(...)` specificity on `button[aria-pressed='true']`, dark-mode hardcoded light hex tokens, and ARIA `aria-selected`/`role="tab"` mismatches.
3. **Ghost-vs-Sim validation parity:**
   * Extract pure validation and pricing functions (`validateRunway`, `validateResize`, `validateRoad`, `validateDepot`, `validateBuilding`, `validateStand`, `validateApron`, `taxiwayReclassCost`) into `src/shared/` and call them from both `Airfield` and `ToolController`.
4. **IndexedDB storage, crash safety and security (includes Claude findings):**
   * Fix `exitToMenu` autosave race (`App.tsx:139-181,252-259`): capture `SaveHeader` metadata and thumbnail synchronously in `requestSave()` and await `putSave` before switching to `menu`/`startDemo()`.
   * In `src/ui/saves.ts`: cache one `Promise<IDBDatabase>` connection (stop leaking handles), upgrade IndexedDB `v1 -> v2` to split `headers` and `blobs` object stores so `listSaves()` reads headers without loading every compressed save blob into RAM, add `crashLogs` store, and attach `.catch()` handlers with user-facing error notices on `putSave`, `renameSave`, `duplicateSave`, `deleteSave`, and `exportToFile`.
   * Add a Preact `useErrorBoundary` Error Boundary wrapping `<App />` with recovery options; use `pkg.version` and guard `navigator.clipboard?.writeText` in `CrashPanel.tsx`; throttle `visibilitychange` autosave to >= 5 game minutes and add `beforeunload` dirty prompt; gate `window.__store`/`__send`/`__renderer` behind dev/test mode (`import.meta.env.DEV` or test flag).

## Acceptance criteria
* `npm run verify -- quick` passes.
* Playwright tests verify `Enter` activates buttons, Minimap hide/show renders live canvas, Taxiway reclass Apply enables and matches sim cost, Rapid Exit ghost shows runway/dist/angle, `Ctrl+R` is not swallowed, and IDB `v1 -> v2` header/blob migration works.
