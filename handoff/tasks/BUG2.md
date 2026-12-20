# BUG2. Backlog sweep 2

## Goal

Fix every `handoff/BACKLOG.md` entry that needs no unbuilt feature (owner, 2026-12-20).

## Read first

`handoff/BACKLOG.md`, `handoff/PITFALLS.md`, `handoff/QUESTIONS.md` 2026-12-20.

## Decisions

See `handoff/QUESTIONS.md` 2026-12-20: eight entries are fixed, the five feature gaps stay logged, TIME1 and T81 leave the backlog, the branch merges to main after a full verify.

## Requirements

1. T35: saves older than version 42 give each stored series the airline that offered it, where its aircraft type names a single airline of the repeated id; otherwise the first, as today.
2. PX10: two passengers that end a walk on the same spot never stand closer than the separation distance minus 0.05 m once both have settled for two samples, and are pushed apart from their arrival tick.
3. R6-12: the main thread builds the taxi plan of the first loaded airfield in an idle slot, so the first hover or tool use after a load does not pay the cold build.
4. T92: the skip to the next morning posts overlays and snapshots at most once per slice, so more of each slice goes to ticks.
5. T78: `buildTestAirport` routes every stand of a 50 stand code C row; the baggage stress scenario runs 50 stands.
6. T75: a screenshot at 30 px/m shows whether the transition badge covers the security lane; if it does, the badge moves off the lane label.
7. T73: a `?fixtures` page draws every kit asset of `src/data/fixtures` with the game's sprite baker, and a screenshot of it is compared with `docs/art/fixture_catalog.png`.
8. T91: the TaxiOut that yields on a connector without a claim no longer blocks a rollout at the exit for good on the burst trajectory of seed GOLDEN-0002.

## Acceptance

Each requirement has a test or a screenshot; full `npm run verify` passes; fixed entries leave the backlog.
