# PX9. Passenger pathing rebuild on a 0.5 m navigation grid

Owner request 2026-12-18. Decisions in `handoff/QUESTIONS.md` (2026-12-18 PX9 and PX10).

## Goal

Passengers never walk through a desk, a machine, a prop, a wall or a queue belt. Every built object blocks at its real shape on a 0.5 m navigation grid, and only the walkable section of a fixture is open, to the passenger it serves. A drawn queue line is a closed lane entered only at its open end and followed slot to slot along its polyline to the desk front.

## Read first

`paxMotion.ts`, `walkGraph.ts`, `serviceNodes.ts` (drawnLine, passPoints), `cohorts.ts` (placeGroup, placeQueue, queueSpot, walkGoal, dwell spots), `src/shared/props.ts`, `src/shared/queueLines.ts`, `src/shared/terminalZones.ts`, `docs/TERMINAL_FIXTURES.md`, `handoff/PITFALLS.md` 25 and 27.

## Decisions

1. Navigation grid: 4 by 4 sub cells of 0.5 m per 2 m terminal cell, aligned with the prop and queue line grid. Derived, never saved, rebuilt with the walk graph and when a queue line changes.
2. A sub cell is solid without floor, under a blocking prop, under a fixture footprint outside the fixture's walk mask, or under a travelator outside its belt.
3. Fixture walk masks come from the fixture kit (`export_fixtures.py`, catalog field `walk`): rectangles in the asset's own 0.5 m units. A walk mask sub cell is entered only by a passenger whose goal lies in a walk mask sub cell of the same fixture.
4. Wall edges and zone access stay on the 2 m cell edges: a step between sub cells of two terminal cells passes the same test as today.
5. A drawn queue line covers the sub cells whose centre lies within half the lane width of its polyline. Those sub cells are closed to every walker. A queuer reaches the open end on foot, then follows the polyline by arc distance; it is released at the head. A walker standing on a closed or solid sub cell may always step out onto open floor, so nobody is trapped by an edit.
6. Flow fields are kept per goal terminal cell, seeded from the open sub cells of that cell, as Uint16 distances in a least recently used cache. Straight walks use a sub cell sight line that never cuts a blocked corner.
7. A walker keeps a body radius from solid sub cells it may not enter.
8. Passenger store gains the followed line and the arc distance, saved, save version 53. Older saves load with no line followed; a queued passenger standing in its line's lane attaches at its projected arc.

## Requirements

1. Navigation grid build with solid, walk mask owner and lane per sub cell.
2. Catalog `walk` rectangles for every walk through fixture, schema validated.
3. Movement, sight, fields and slide on the navigation grid.
4. Queue lane entry at the open end, line following, release at the head, attach after edits and loads.
5. Placement picks standing spots on open sub cells only.
6. Determinism test, save round trip, stress within budget.

## Acceptance

* No walker centre ever enters a solid sub cell or another fixture's walk mask in a 2 000 tick scene with desks, a security lane, props and a serpentine line (test).
* No walker outside a line enters its lane; every queuer enters at the open end (test).
* A queued passenger's position always lies on its polyline (test).
* Two runs from one seed give identical hashes; save and load mid queue continues identically.
* `npm run verify` green, stress within budget, screenshots show people around desks and inside the belts only.
