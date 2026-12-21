# AUD-04: Core Sim Determinism, Saves, Economy Exploits and Worker Robustness

## Goal
Guarantee Hard Rule 4 replay parity while paused, Pitfall #2 save/restore parity, crash-proof worker/save handling, finite/valid command execution, aligned ATC budgeting, and complete `stateHash()` coverage.

## Read first
* `CLAUDE.md`, `handoff/PITFALLS.md` (#2, #5, #27), `handoff/QUESTIONS.md` (2026-12-21 AUD, D1)
* `src/sim/sim.ts`, `src/sim/replay.ts`, `src/worker/sim.ts`, `src/worker/client.ts`, `src/shared/bufferPool.ts`
* `src/sim/save/migrations.ts`, `src/sim/save/pack.ts`
* `src/sim/business/business.ts`, `src/sim/market/market.ts`, `src/sim/market/tenants.ts`, `src/sim/events/director.ts`, `src/sim/ops/traffic.ts` (`MOVEMENT_WINDOW_TICKS`)

## Decisions (settled)
* D1 (owner, 2026-12-21): Option A: align runtime `MOVEMENT_WINDOW_TICKS` in `src/sim/ops/traffic.ts` to 1 game hour (`3000` ticks), matching `src/data/business.json` and `Market.overBudget()`.

## Requirements
1. **Paused replay determinism (Hard Rule 4):**
   * In `src/sim/sim.ts` (`applyPending` / `flushCommands`), run `syncAirfield()` immediately after any command that mutates airfield, depots, stands, or baggage so commands issued across frames while paused execute identically in `runReplay()`.
2. **Save/restore parity (Pitfall #2):**
   * In `Sim.restore()` (`sim.ts:1029-1056`), call `this.staff.refresh()` (syncing `builtFor` and `applyPresence()` without triggering `staffPass`), `this.cleaning.refresh()` (recomputing `cleanliness`), `this.business.updateServiceLevel()`, and compute initial `paxScore`/`airlineScore` without mutating `rating`.
   * Clear `noRoadWarned`, `noVehicleWarned`, `farStandWarned` in `Sim.restore()`.
   * Compute `gameSeconds` deterministically from `this.tick * TICK_SECONDS` instead of accumulating `+= 0.1`.
   * Fix `insertNewServiceRows` (`migrations.ts:709`) fallback from `0` to `OLD_QUEUE_SLOTS` (`32`), and replace `Array.prototype.slice.call` in `unpackInto` (`pack.ts:29`) with `src.subarray(0, target.length)`.
3. **Worker crash safety and save validation:**
   * Wrap `loop()` in `src/worker/sim.ts:151-230` in `try/catch` that halts `loopHandle` and posts `{ type: 'error', tick, seed, message, commands: sim.log.tail(500) }`.
   * In `worker/sim.ts:242-257` (`case 'init'`), construct and `restore()` into local `nextSim` BEFORE assigning `sim = nextSim` and posting `reset`; reset `overlayPublisher` and `overlayScratch`; in `SimClient.handle('reset')`, return and null `prev` and `curr` buffers.
   * In `migrations.ts:102-105`, reject `!Number.isInteger(save.version) || save.version < 1 || save.version > SAVE_VERSION`, clone before mutating, add top-level zod save envelope validation, and verify `bin.length % ctor.BYTES_PER_ELEMENT === 0` in `unpackTyped` (`pack.ts:14-20`).
   * Enforce `buffer.byteLength === SNAPSHOT_BYTES` and prevent duplicate pushes in `SnapshotPool.release` (`bufferPool.ts:24-28`).
   * Commit frozen golden save fixtures (v10, v28, v42, v48, v54) under `tests/fixtures/saves/` and test migration + load determinism.
4. **Command validation and economy/clock/event fixes:**
   * Guard numeric commands against `NaN`/non-finite/out-of-domain inputs (`takeLoan`, `repayLoan`, `buyGse`, `setFee`, `zoneUnit`, `testArrival`; ideally centralized zod command validator at `Sim.apply` / worker boundary).
   * Align `MOVEMENT_WINDOW_TICKS` to `60 * TICKS_PER_MINUTE` (`3000`) per D1.
   * Fix `Market.place` (`market.ts:218-229,343-352`): prevent spawning a second same-day flight for a series already flown today, check `atcOk`, and align ETA to `midnight + s.minute * TICKS_PER_MINUTE`.
   * Wire `Journeys.cancelled(f)` and `Director.dropFee(serial)` on `cancelFlight`, `Market.dropToday`, `Traffic.divert`, and arrival refusals; bump `business.version++` on `cancelFlight`.
   * Stop `Market.sign` (`market.ts:99-116`) from resetting `happiness` to `H.start` or rerolling offers for free on unsign/re-sign.
   * Clamp `this.loanOriginal = Math.min(this.loanOriginal, this.loan)` on partial `repayLoan` (`business.ts:1787`).
   * Pass `this.tick` instead of stale `this.traffic.nowTick` to `market.place`, `market.renew`, `business.signAirline`, and `business.setWeather`.
   * Cancel/pause `skipDay` (`worker/sim.ts:158-176`) when `director` raises a pending event.
   * Reuse `dropGrid(i)` in `demolishTerminal` and zero-cell `terminalBuild` (cleans `fixtureWorks`) and include `queueLines` cost in terminal demolish refund.
5. **Complete `stateHash()` coverage:**
   * Fold all forked RNG streams (`traffic.rng`, `weatherRng`, `business.rng`, `marketRng`, `seriesRng`, `serviceRng`) and missing gameplay-affecting arrays/fields across `Traffic`, `Gse`, `Airfield`, `Business` (hash weather by enum index, not `.length`), `Market`, `Tenants`, `Director`, `PassengerStore`, and `Journeys`.

## Acceptance criteria
* Tests pass for: paused multi-command replay (`buildDepot` + `buyGse`, `buildStands` + `placeSeries`), mid-hour save/restore parity, `NaN` command rejection, corrupt/NaN-version save rejection, frozen golden save fixtures, same-day series move exploit prevention, loan partial-repay stability, and `npm run verify -- quick`.
