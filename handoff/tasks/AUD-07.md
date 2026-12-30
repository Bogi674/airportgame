# AUD-07: Simulation Hot-Path Scaling and True Stress Budgets

## Goal
Meet the `< 4 ms` medium (50 aircraft, 300 vehicles, 40 000 passengers) and `< 8 ms` large (150 aircraft, 900 vehicles, 100 000 passengers) simulation budgets on both mean and p99, harden `no-hot-allocation`, and close all stress benchmark gaps.

## Read first
* `CLAUDE.md`, `docs/PERFORMANCE.md` (sections 1, 2, 3, 9)
* `src/sim/vehicles/gse.ts`, `src/sim/ops/traffic.ts`, `src/sim/airfield/network.ts`
* `src/sim/passengers/{passengers,journeys,paxMotion}.ts`, `src/sim/ops/baggage/baggage.ts`, `src/sim/terminal/walkGraph.ts`, `src/shared/{fixtureKit,props}.ts`
* `eslint-rules/no-hot-allocation.js`, `scripts/stress.ts`, `perf-baseline.json`

## Requirements
1. **`Gse` scaling (`src/sim/vehicles/gse.ts`, `src/sim/sim.ts`):**
   * Add a compact `activeList` (`activeCount`) to `Gse` and iterate active vehicles only across `move`, `crewGone`, `clearAt`, `hasTrain`, `takeSlot`, and `Sim.writeSnapshot`.
   * Index road vehicles by road edge / spatial bucket to replace the `1024 x 1024` nested `findAhead()` loop (`gse.ts:492-513`).
   * Hoist closures in `dockPathFor` (`L976`), `takeSlot` (`L1158`), and `stepSlotWork` (`L1268`); pre-index `standId -> standIndex` and `cateringTruckCount` on rebuild in `sim.ts` (removes hot `.find`/`.filter` calls from `GseHost` and `turnaround.ts:149-150`).
   * Iterate `activeList[0..count)` in `Traffic.taxiOnEdges` (`traffic.ts:722`).
2. **`Traffic` and `Network` scaling (`src/sim/ops/traffic.ts`, `src/sim/airfield/network.ts`):**
   * Maintain per-edge aircraft linked lists (`edgeHead[E]`, `edgeNext[MAX_AIRCRAFT]`) so `priorityHolder`/`conflictHolder` (currently `O(N^3)`) and `leaderLimit` (currently `O(N^2)`) inspect only relevant edges.
   * Precompute per-aircraft `standIdx` and `entry -> rwyIdx / hold` tables in `setAirfield`; replace hot `.findIndex`/`.find`/`[1, -1]`/`.split` calls inside `update()` and reuse scratch arrays in `trySpawnArrival()`.
   * Cache per-edge AABBs in `TaxiNetwork.assemble()` and AABB-cull `buildConflicts()` (`network.ts:655-737`) using squared distances.
3. **`Passengers`, `Baggage` and `WalkGraph` scaling:**
   * Add compact `activeList` (or shrinkable `hi`) to `Journeys` and `PassengerStore` so `PaxMotion.step()` and `onPushback` avoid scanning dead tail slots.
   * Cache standing Airside placement (`dwellMask`/`dwellX`/`dwellY`) in `Journeys.dwellGroup()` (`L1043-1083`) so standing Airside passengers do not re-run 48 raycasts every 5 ticks.
   * Eliminate `O(hi^2)` scans (`leaveBays`, `admitToCarousels`, `headOf`, `dropBags`), `{ route }` allocations (`L1155`), and tick-loop `Map.set` (`L474`) in `src/sim/ops/baggage/baggage.ts` using per-node typed-array counters, out-params, and indexed link arrays.
   * Pre-index `FIXTURE_CATALOG.assets` in a lookup map (`fixtureKit.ts`, `fixtureGrow.ts`); rewrite `walkGraph.ts:footprintsAround` to `O(boxArea)`; localize `props.ts:planProp` block-mask delta; optimize full `walkGraph` build in `terminal640` under the 100 ms rebuild budget (down from 161 ms); replace `Staff.gridOf` `.findIndex` closure with a plain `for` loop.
4. **Hot-allocation enforcement and true stress suite:**
   * Annotate all hot per-tick functions (`Sim.step`, `Sim.runSubsystem`, `PaxMotion.step`, `Journeys.update`, `Baggage.update`, `Gse.move`/`scan`, `Staff.update`) with `// hot`.
   * Harden `eslint-rules/no-hot-allocation.js` to catch `Array.from`, `Object.keys/values/entries/assign`, `.splice()`, `.toSorted()`, and string allocations.
   * Gate `p99` budget/regression and `writeSnapshot` in `scripts/stress.ts`, and align `medium` (50 ac, 300 veh, 40k pax) and `large` (150 ac, 900 veh, 100k pax) stress scenarios with `docs/PERFORMANCE.md` section 1 (including `minPeak` and `minPeople` assertions).

## Acceptance criteria
* `npm run verify` passes with zero `no-hot-allocation` warnings, zero deadlocks in `people20k`, and both mean and p99 under budget (`< 4 ms` medium, `< 8 ms` large).
* Report before/after stress numbers to the owner before any `--update-baseline`.
