# AUD-02: Airfield, Traffic and GSE Core Blockers

## Goal
Eliminate every verified aircraft/vehicle deadlock, runtime crash, fleet counter leak, runway reservation leak, and airfield undo/redo bug, with one clean save format migration (`v54` to `v55`).

## Read first
* `CLAUDE.md`, `handoff/PITFALLS.md` (#1, #2, #4, #5), `handoff/QUESTIONS.md` (2026-12-21 AUD, D3)
* `src/sim/vehicles/gse.ts`, `src/sim/vehicles/roads.ts`
* `src/sim/ops/traffic.ts`, `src/sim/airfield/airfield.ts`, `src/sim/airfield/network.ts`
* `src/shared/pavement/fillet.ts`, `src/shared/standFork.ts`, `src/shared/surfaceRules.ts`
* `src/sim/save/migrations.ts`, `src/sim/passengers/journeys.ts` (`spendBudget`)

## Decisions (settled)
* D3 (owner, 2026-12-21): Bump `SAVE_VERSION` from `54` to `55` once in this task to add `Gse.fromUnit` and drop the unused 256 KB `Journeys.spendBudget` array in the same migration.

## Requirements
1. **GSE blockers (`src/sim/vehicles/gse.ts`, `src/sim/vehicles/roads.ts`):**
   * Reset `this.depSent[a] = -1` in `spawnCrew(a)` and whenever `st !== AcState.Turnaround` in `scan()` (or store flight serial instead of slot index `f`) so reusing `(a=0, f=0)` never deadlocks turnarounds on `LOAD`.
   * In `onRoadsRebuilt()` (lines 432 to 446), unconditionally transition every non-aborted `RoadIn` vehicle off the destroyed `RoadNet` (clearing `rStand[v] = -1` and placing/queuing safely) instead of ignoring `reachStand(v) === false`.
   * Add saved `fromUnit = new Uint8Array(MAX_VEHICLES)` (saved in `arrays()` and migrated in `v54 -> v55` using `roads.isUnitRoute` heuristic or zero default), set it in `spawnDock`, and check `this.fromUnit[c] === 1` in `free(v)` so adding/removing stands never corrupts `outUnit` or `out[kind]`.
   * Set `this.outN[v] = 0` inside the `turnBack[v] === 1` branch of `reachStand(v)` (lines 682 to 687) so turned-back tractors never drive through aircraft when `front[a]` is busy.
2. **Traffic blockers (`src/sim/ops/traffic.ts`, `src/sim/airfield/network.ts`):**
   * Fix forward `activeList` iteration mutation in `setAirfield()` (line 435) and `update()` (line 1411) by iterating in reverse or deferring `rebuildActive()` until after the loop.
   * Validate `rwyIdx[i] < af.runways.length` and `entryIdx[i] >= 0` for all departing ground states (`TaxiOut`, `Holding`, `LineUp`, `Pushback`) in `replan()`, `afterReplan()`, `tryClearDeparture()`, and `beginTakeoff()` (reroute or `removeAircraft(i, 'lost')` instead of crashing on `af.entries[-1]` or freezing in `Holding`).
   * Restore `entryInbound`/`entryDeparting` and `entryCounted` during `replan()`/`afterReplan()` after `setAirfield()` resets them.
   * Release runway reservation `rsvCat[slot] = -1` on `allocAircraft() < 0` in `trySpawnArrival()` (line 1260) and whenever `rwySlot[i] >= 0` in `removeAircraft()` (lines 1349 to 1369).
   * In `extendBehind()` (lines 2762 to 2802), exclude edges where `net.nodeOnRunway[other] === 1 || net.edgeClosed[f] === 1 || net.edgeMaxCode[f] < codeIndex(...)`.
   * Begin holding-line braking on the penultimate edge (`idx === routeLen - 2`) so departures on short runway connectors do not overshoot holding lines.
   * Replace duplicated `ACR_OF` (lines 112 to 116, wrongly applying concrete's 1.1x to all surfaces) with `acr()` from `@data/aircraft`.
   * Fix `detectDeadlocks()` (lines 2985 to 3058): populate `deadlockUntil` before breaking locks, remove the early `return` at line 3046 that skips the `stuckTicks` watchdog and concurrent cycles, and raise the 10-hop cycle cap.
   * Remove dead `ignoreLocks` typed array and hot-path branches (ignore gracefully when loading old saves).
   * In `network.ts:606-633`, record `HoldInfo` per incoming edge/side instead of breaking after the first edge per entry.
3. **Airfield and fillet blockers (`src/sim/airfield/airfield.ts`, `src/shared/pavement/fillet.ts`, `src/shared/standFork.ts`):**
   * Bump `this.towersVersion++` in `applyTowerSwaps` and check `insufficientFunds` BEFORE the `towerSwaps` early return in `redo()` (lines 1536 to 1562).
   * Do not call `this.refresh()` on refused `reclassTaxiway` (lines 1184 to 1187) or refused `moveHolding` (lines 1209 to 1215).
   * Batch `removeItems` + `addItems` into one helper calling `refreshFor` once (eliminates double rebuilds and spurious rebuild on empty road-cut undo).
   * Guard divide-by-zero in `fillet()` (`fillet.ts:34-61`) and callers (`standFork.ts`, `pavement.ts`) for near-0 and near-180 degree arms.
   * Align `makeTaxiway` and `startWorks` cost calculations with `taxiwayArea` (shoulders included); clear or record ops for in-place mutating commands (`editTaxiway`, `reclassRunway`, `resizeRunway`, `reverseTaxiway`, `resurface`, `reclassTaxiway`, `turnPad`) so Undo never orphans or corrupts objects.
4. **Save migration `v54 -> v55` (`src/sim/save/migrations.ts`, `src/sim/passengers/journeys.ts`):**
   * Bump `SAVE_VERSION` to `55`, migrate `gse.fromUnit`, and drop unused `Journeys.spendBudget` (ignoring it cleanly on older saves).

## Acceptance criteria
* Dedicated failing-first unit tests reproduce and verify fixes for: `(a=0, f=0)` slot-reuse baggage deadlock, `activeList` removal during `setAirfield`/`update`, `onRoadsRebuilt` occupied-stand `RoadIn`, `fromUnit` across stand add/remove, deleted runway/entry during `Holding`, connector exclusivity after edit, tower undo/redo budget + negative cash, `fillet` acute/180° arms, and `v54 -> v55` save migration.
* Determinism test (2,000 ticks twice, identical hashes) and `npm run verify -- quick` pass.
