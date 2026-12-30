# AUD-10: Break Circular Dependencies, Deduplicate Helpers, Data-Driven Constants and Dead Code

## Goal
Eliminate all 3 runtime circular dependency clusters, consolidate duplicated utilities across sim/shared/render/UI (including Claude's save-pack loop and deg-to-rad findings), externalize remaining hardcoded spec/palette numbers into `src/data/*.json`, and remove dead code and unused strings.

## Read first
* `CLAUDE.md` (Hard Rule 11, Definition of Done), `handoff/PITFALLS.md` (#6, #10, #11)
* `src/data/schemas/{needs,staff}.ts`, `src/shared/{business,protocol,terminalOps,terminalRooms,terminalZones,geom,validate,airfield,roadGraph,aircraftFootprint,polylineCut,surfaceRules,site}.ts`
* `src/sim/{ops/traffic,ops/performance,business/business,world/parcels,vehicles/gse}.ts`, `src/sim/save/pack.ts`
* `src/render/sprites/{vehicleSprite,aircraftSprite,fixturePlan,peopleShapes}.ts`, `src/render/markings/{airfieldPaint,standPaint,roadPaint,towerPaint}.ts`, `src/render/renderer.ts`
* `src/ui/{Planner,Sheets,alerts,ContextBar,BuildPanel,TopBar,Wizard,PauseMenu,theme.css}`, `src/ui/tools/controller.ts`, `src/ui/strings/en.json`

## Requirements
1. **Break all 3 runtime circular dependency clusters (and upward `shared -> sim` import):**
   * Extract zero-import enum key tables (`FIXTURE_KEYS`, `SHOP_FIXTURE_KEYS`, etc.) to `src/shared/keys.ts` and `Command` types to `src/shared/commands.ts` (breaks `data <-> shared` cycle and `shared/protocol.ts -> @sim/commands`).
   * Untangle `src/shared/terminalOps.ts <-> terminalRooms.ts <-> terminalZones.ts` by extracting low-level grid accessors/helpers into `src/shared/terminalGrid.ts`.
   * Untangle `src/ui/Planner.tsx <-> src/ui/Sheets.tsx` by extracting shared sheet shell/timeline helpers.
2. **Consolidate duplicated code across all layers:**
   * Terminal grid: unify cell-index lookup (6 copies), wall-edge lookup (5 copies), `ROT_STEP` (3 copies), `TAIL_ROT = 5` (12+ files), terminal grid deep-clone (3 copies), and `segDist2` (2 copies) in `src/shared/terminalGrid.ts`.
   * Geometry: unify heading-to-unit-vector (6 copies, LUT-based), Shoelace polygon area (4 copies), monotone-chain `convexHull` (`aircraftFootprint.ts` + `gse.ts`), `polylineLength`/`polylineCut` (`airfield.ts:1406` + `shared/polylineCut.ts`), `round05` (3 copies), deg-to-rad helpers (6+ copies), `distToSegment`, `apronContains`, and `surfaceRank`.
   * Save packing (Claude finding): extract shared typed-array `packArrays`/`unpackArrays` helper in `src/sim/save/pack.ts` to replace the 6 duplicated pack/unpack loops across sim subsystems.
   * Render: extract shared clipped 45° hatching helper (6 copies), `PaintWindow`/`lineM` (4 copies), color shade/darken helper (3 copies), `drawChunkLayer` (`drawChunks`/`drawOverhead`), and screen-space tag de-overlap (`drawNameTags`/`drawZoneTags`).
   * UI: unify `parseEvent` (4 copies), `problemText` (2 copies), `useFocusTrap` hook (`PauseMenu`, `Wizard`, `DemolishConfirm`), `prevailingWind` (2 copies), and `shapesFor` vs `previewDemolish`.
   * Sim misc: unify `buyParcel`/`buyParcels` (`sim.ts:833,944`), use `ParcelType` constants in `site.ts:48`, and hash `Float32Array` directly via `Uint32Array` view in `hashSite()` (removes 5.12 MB temp `Float64Array`).
3. **Externalize hardcoded gameplay and palette constants (Hard Rule 11):**
   * Move hardcoded gameplay/spec constants from `traffic.ts` (`L51-98,1167,1186-1187`), `performance.ts` (`L6-53`), `business.ts` (`L64-66`), `site.ts` (`L40-62`), and `parcels.ts` (`L27-30`) into strict-schema JSON files under `src/data/`.
   * Move hardcoded GSE vehicle colors (`vehicleSprite.ts:3-14`) into `src/data/gse.json` and align `ROAD_FILL`/`WHITE`/`RED` in `standPaint.ts`/`airfieldPaint.ts` with `src/data/paint.json`.
4. **Delete dead code and unused strings:**
   * Wire `PROTOCOL_VERSION` check in worker handshake (or remove it) and prune the 7 other unused exports (`isWindowWall`, `ALL_DAYS`, `buildUnitPrice`, `SHOP_FIXTURE_KEYS`, `TERMINAL_LEVEL_MAX`, `taxiLine`, `saveHeader`) plus dead `controller.ts:1421,1435-1443` runway-shorten branch, dead `theme.css:85-91` `.hud`/`.cluster` selectors, dead lines in `taxiPlan.ts:570,604` / `airfieldPaint.ts:452-453`, and ~30 unused/empty keys in `src/ui/strings/en.json`.

## Acceptance criteria
* Runtime circular-dependency check reports **0 cycles**.
* `npm run verify -- quick` passes with bit-identical replay/determinism hashes.
