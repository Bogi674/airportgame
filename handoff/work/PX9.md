# PX9 work notes

Plan for the pathing rebuild. Deleted when PX9 closes.

## Model

* Navigation grid: 4 x 4 sub cells of 0.5 m per terminal cell. `kind` per sub cell: 0 open, 1 hard (no floor, fixture body, travelator frame), 2 prop (blocking prop, entered only as the goal sub cell). `owner`: anchor array cell of the fixture whose walk mask holds the sub cell, else -1. `lane`: index into `g.queueLines` of the line whose lane holds it, else -1.
* Built by `PaxMotion.sync` from the grids whenever `walkVersion` changes (a queue line edit bumps it too). Never saved.
* Steps between sub cells of two terminal cells pass `stepAud` of a zone access built without the 2 m prop blocking.
* Entering sub cell t for a walker with goal sub cell G: hard never; prop only when t is G or owner[t] is not -1 and equals owner[G] (owner of a seating body is its anchor, of a blocking prop minus prop index minus 2); lane only when t is G; open always, a fixture walk mask included (it is open to every walker, the direction and audience come from the zone access of the cell edges). Leaving onto open is always allowed, so an edit traps nobody.
* Fields: key is the goal terminal cell when G is plain open (seeds: its plain open sub cells), else G itself. Uint16 distances, least recently used cache.
* Walk masks: catalog field `walk`, rectangles in meters of the art frame, mapped to grid meters with the same centre and rotation as the renderer (`fixtureBody`, `drawFixture`). A sub cell is in the mask when its centre lies strictly inside a rectangle and inside the footprint.
* Queue lanes: sub cells whose centre lies strictly within half `laneWidthM` of the polyline. Followers (S4) move on the polyline by arc distance and never use the grid.

## Walk rectangles (meters, art frame, from the fixture generators)

| Asset | Rectangles |
| --- | --- |
| security.l1 | [0,2.3,13.6,3.5], [13.6,2.3,16,2.9] |
| security.l2 | [0,2.08,5.92,2.84], [5.92,2.2,16,3.1] |
| security.l3 | [0,2.6,0.64,3.3], [0.64,2.25,5.9,3.3], [5.9,2.31,7.3,2.93], [7.3,2.25,12.2,3.3], [12.2,2.9,13.3,3.3], [13.3,2.25,16,3.3] |
| passport.l1 to l3 | [1.2,0,1.9,2] |
| eGate | [0.66,0,1.34,2] |
| securityExit.staffed | [2.1,0,3.9,4] |
| securityExit.auto | [0.15,0,1.85,6] |
| securityExit.revolving | [0.9,-0.7,1.7,3.3] (art 2.6 m centred on 4 m; the drum's middle column, decision: orchestrator, the art does not define the gap) |
| customs | [0.1,0,1.9,4] (green channel only) |
| gateDesk.l3 | [3.34,0,3.96,2] (priority lane) |
| circulation.travelator8/16/24 | [0.33,0,1.32,L], [2.28,0,3.27,L] |

Closed flaps, drop arms and sliding doors count as open.

## Slices

1. Data: generator `walk` field, schema, catalog regenerated; kit asset tables and kit rotation moved from the renderer to `src/shared/fixtureKit.ts` with the walk rectangle transform.
2. Sim: `navGrid.ts` build (kind, owner, lane) and tests.
3. Sim: movement, sight, fields and slide on the navigation grid, body radius.
4. Sim and save: queue lane following, save version 53, attach and release.
5. Sim: placement spots on open sub cells; screenshots, stress.
6. Close: docs, roadmap.

## Criteria

- [x] S1 walk masks in data (bfb5755)
- [x] S2 navigation grid
- [x] S3 movement on the grid
- [x] S4 queue lanes
- [x] S5 placement (visual check pending)
- [ ] full verify, stress numbers
