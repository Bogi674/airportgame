# PL2 stand snap on an apron

Spec: ROADMAP row PL2, `handoff/QUESTIONS.md` 2026-11-26 and 2026-12-07.

Already built: flush snap to the apron edge (`flushStand`) and the row snap to the next built stand (`snapStandRow`). Missing: a construction grid on the apron.

## Decisions

* Every apron gets one grid, `apron:<id>`, along the longest edge of its outer ring, origin at that edge's first vertex, 2 m minor and 10 m major. Ties take the first edge in ring order.
* Apron grids come after the runway and taxiway grids, so existing ids and order stay.
* `alignedOrigin` (save migration 48) ignores apron grids, so migrated saves do not change.
* The tools offer the apron grid while the cursor is inside the apron and no runway or taxiway grid is in reach.

## Slices

1. Shared: apron grids, label, tests.
2. UI: offer the apron grid inside an apron; stands snap to it.

## Criteria

- [ ] A stand on an apron snaps to the apron grid, the apron edge and the next stand
- [ ] Migration 48 output unchanged
