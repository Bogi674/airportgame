# PX6. Individual passengers in the sim

Roadmap row PX6. Decisions: `handoff/QUESTIONS.md` 2026-12-01 and 2026-12-02 PX6.

## Goal

Every passenger is a slot in a struct of arrays passenger store with its own traits, needs, satisfaction, position, heading, path state, visit state and group id. Cohorts remain the group and booking record. Sub cohorts are gone: a passenger visits shops, seats and toilets on its own and walks back to its group.

## Read first

`src/sim/cohorts/cohorts.ts`, `src/sim/cohorts/traits.ts`, `src/sim/cohorts/walkSample.ts`, `src/sim/save/migrations.ts`, `handoff/PITFALLS.md` 2, 8, 23, 25 to 27, `handoff/RECIPES.md` R3 and R9.

## Decisions

1. Store in `src/sim/cohorts/passengers.ts`, capacity `PROFILES.passengers.capacity` = 65 536, allocated once, free list, no allocation in the tick.
2. A cohort maps member k to a passenger index in `pax[c * M + k]`, -1 for none. The group id of a passenger is its cohort slot.
3. A cohort whose members cannot be allocated stays in its first stage and retries after `RETRY_TICKS`; it never advances without members.
4. Positions in metres. Walking members follow the group's route in single file, member k at `k * walkSample.trailStepM` behind the leader; queued members take consecutive queue spots; dwelling and seated members take their own spot. No avoidance (PX7). Positions are refreshed round robin, one cohort in `STEP` per tick, and saved.
5. Visits per passenger with their own visit stage, node, target and timer; the sub cohort fields `parent` and `FLAG_SUB` are removed.
6. Save version 49 migrates member blocks and sub cohorts into the store. The render sample stays until PX8.
7. Hard rule 6 in `CLAUDE.md` is rewritten to individual passengers grouped by group id, owner approval 2026-12-01.

## Requirements

1. The store with alloc, free, save, load and hash.
2. All member data reads and writes go through the store; cohort member blocks are removed.
3. Per passenger positions and path state as in decision 4.
4. Per passenger visits as in decision 5, with the same need, satisfaction and rejoin results as before for a group of one.
5. Save 48 loads into 49 with the same passengers, needs and satisfaction, sub cohorts merged into per passenger visits.
6. Determinism test: 2 000 ticks twice from one seed give identical hashes, and a save and load mid run keeps the hash.

## Acceptance

* `npm run verify` green, stress people20k inside its 4 ms budget with every passenger in the store.
* Tests for the store, the migration, single file spacing, one spot per queued member and a per passenger visit.
