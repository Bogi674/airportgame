# PL3 edge grids

Spec: ROADMAP row PL3, `handoff/QUESTIONS.md` 2026-11-26 and 2026-12-07.

## Decisions

* `constructionGrid.showWithinM` (60) in `airfield_codes.json`: a grid is offered when the cursor is within 60 m of its object's edge (runway or taxiway pavement edge, apron polygon, terminal footprint). The strip drawn is the object's extent along the grid, and 60 m beyond its edge on each side across it (aprons and terminals: their box in the grid frame grown by 60 m).
* Each grid carries its strip bounds in meters in its own frame; the renderer draws only inside them. Snapping math is unchanged.
* Choice of grid: the kept grid while in reach; a point on runway or taxiway pavement takes that grid; a point inside an apron takes the apron grid; otherwise the object with the nearest edge within 60 m.
* Terminals: one grid per building on its ground floor, `terminal:<building>`, origin at the grid corner and heading of the terminal, 2 m cells. Terminal grids come after apron grids and `alignedOrigin` ignores them.
* The apron rectangle tool already snaps corners to the offered grid, so the wider reach makes it snap to the strips.

## Slices

1. Shared: data key, bounds, terminal grids, gridAt reach, tests.
2. Render and UI: strip drawing, terminals passed in, labels, screenshot.

## Criteria

- [ ] Strips show within 60 m of runways, taxiways, aprons and terminals
- [ ] The apron rectangle corners snap to a strip
- [ ] Migration 48 output unchanged
