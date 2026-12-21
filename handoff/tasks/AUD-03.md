# AUD-03: Passengers, Terminal, Staff and Baggage Blockers

## Goal
Fix broken StaffDoor screening rooms, post-PX10 baggage capacity/delivery bugs, unreachable-gate `Infinity` timers, walker resets on edits, `bagDrop` flow, trapped walkers, negative-coord janitor stations, relief cleaner leaks, and zoning/queue edge cases.

## Read first
* `CLAUDE.md`, `handoff/PITFALLS.md` (#6, #25, #26, #27), `handoff/QUESTIONS.md` (2026-12-21 AUD, D2)
* `src/shared/baggageNodes.ts`, `src/shared/openings.ts`, `src/sim/ops/baggage/baggage.ts`
* `src/sim/passengers/journeys.ts`, `src/sim/passengers/paxMotion.ts`
* `src/sim/staff/staff.ts`, `src/sim/staff/cleaning.ts`
* `src/shared/{terminalRooms,props,queueLines,terminalOps,useArea}.ts`, `src/sim/terminal/{overlays,serviceNodes,walkDistance}.ts`

## Decisions (settled)
* D2 (owner, 2026-12-21): Option A: kiosk passengers with bags (`bags > 0`) route to `bagDrop` before security, falling back to `checkIn` when no `bagDrop` exists.

## Requirements
1. **Baggage blockers (`src/shared/baggageNodes.ts`, `src/sim/ops/baggage/baggage.ts`):**
   * Accept `isDoorWall(w) || w === WALL.StaffDoor` in `screeningRoomOk()` (`baggageNodes.ts:264`).
   * Fix post-PX10 `BATCH_CAP = 4096` overflow by aggregating departing bags by `(flightSerial, dropId)` (or scaling capacity with a free list).
   * Reject/expire `BayIn` arrival batches when a bay has no carousel (or count missing at unload when `carouselOf(bay) === null`).
   * Expand delivery ring (`deliSerial`/`deliTick`, `MISS_ROWS = 64`) to 512+ and persist the resolved arrival carousel `(building, cell)` at `unloaded()` so slow arriving passengers do not lose bags if their aircraft departs before they reach claim.
2. **Passenger journeys and motion (`src/sim/passengers/journeys.ts`, `src/sim/passengers/paxMotion.ts`):**
   * Check `Number.isFinite(walkDistance(...))` in `assignedDeskNode()` and guard `Number.isFinite(dist)` in `walk()` (`journeys.ts:2121-2131`) so unreachable gates never truncate `Infinity` into `0` inside `Int32Array` `timer`.
   * Preserve walker anchor (`FLAG_AT_VISIT` + `keepAnchor(c)` + `hereNode(g, c)`) across terminal edits in `resetWalkers()` (`L1443-1457`), `evict()` (`L1503-1505`), and `join()` (`L2022-2034`), routing `ToGate` through `assignedDeskNode` first.
   * Implement `bagDrop` flow per D2 so kiosk users with bags check bags at `BAG_DROP` before security and `bagDrop` desks are actively used.
   * Add `Journeys.cancelled(f)` (wired in `AUD-04` or right here for `cancelFlight`/`dropToday`/`divert`/arrival refusal) so cancelled/rescheduled flights release passengers cleanly without `SAT.missedPenalty` or infinite retry loops.
   * In `PaxMotion.navStep()` (`paxMotion.ts:682-697`), allow a walker already inside a queue lane or prop (`n.lane[s] >= 0` or `n.kind[s] === NAV.Prop`) to step to adjacent subcells of the same lane/prop so displaced walkers can always walk out to open floor.
   * Upgrade `FieldSet.stamp` and `wideStamp` (`paxMotion.ts:119,125`) to `Float64Array` and reset `seen.fill(0); seenClock = 0` before `Int32` overflow.
3. **Staff and cleaning (`src/sim/staff/staff.ts`, `src/sim/staff/cleaning.ts`):**
   * Replace `x + 65536 * y` bit-packing in `standCell()` (`staff.ts:418-490`) with scratch `(standX, standY)` + boolean return so negative terminal grid coordinates work for janitor stations.
   * Fix relief cleaner leak in `CleanBack` (`staff.ts:903-914`): release relief cleaner to leave when `covering[m]` is back `OnDuty` or `< 0`; in `CommuteHome` (`staff.ts:839`), return displaced relief staff to `Standby` instead of `ClockOut`.
   * Exclude `Stage.Deboard` from room dirt accumulation (`cleaning.ts:126`) and call `recomputeCleanliness()` at the end of `Cleaning.refresh()`.
4. **Terminal zoning, queues, overlays and determinism hygiene:**
   * Use `effectiveZones(g)` and allow `ZONE.International` in `terminalIssues()` (`terminalRooms.ts:171-195`), `vendingPoints()` (`props.ts:576`), and `propTotals()` (`props.ts:603-625`).
   * Reject neighbors across `wallBetween` or different effective zones in `queueBank()` (`queueLines.ts:74-93`).
   * Prune/validate `g.queueLines` on terminal erase/wall/fixture edits in `terminalOps.ts`, and run `wallCutsProp` (plus `doorFacesProp` for doors) in `op === 'opening'` (`terminalOps.ts:740-771`).
   * Forward `skip` from `planPropWithUse(g, p, skip)` to `planProp(g, p, skip)` (`useArea.ts:240-247`, `props.ts`).
   * Fix `overlays.ts` (`ToEmigration`, `cellIndex`, `sn.qLead[node]`) and `serviceWait()` (`serviceNodes.ts:812-821`) for blocked and mixed-level bank desks; bind `aud` to `SampleCache` at construction (`walkDistance.ts:213-216`); replace `Math.hypot` in sim/shared state math with `Math.sqrt(dx * dx + dy * dy)`.

## Acceptance criteria
* Repro unit tests pass for StaffDoor screening room, `BATCH_CAP` under heavy check-in, post-departure arrival bag claim, unreachable gate, edit-while-walking airside, `bagDrop`, trapped lane/prop exit, negative-coord janitor, relief cleaner handoff, `effectiveZones` comfort/issues, and `queueBank` wall separation.
* Determinism test (2,000 ticks twice) and `npm run verify -- quick` pass.
