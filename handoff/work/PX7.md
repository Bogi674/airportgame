# PX7 and PX8. Individual movement and render

Work notes, written 2026-12-03. Deleted when PX7 and PX8 close.

## Decisions (owner, 2026-12-03)

* PX7 and PX8 run as one task, in the sim: every passenger is an agent that walks toward its goal each tick.
* Groups walk in loose pairs side by side behind the leader, keeping right.

## Plan

1. Sim: placement writes a goal per passenger (gx, gy, goal heading, mode) instead of the position. A motion step
   (src/sim/cohorts/paxMotion.ts) moves every shown passenger toward its waypoint at its own speed, crosses a cell edge
   only where the zone access lets a passenger through, and slides along walls. Waypoints come from a straight line of
   sight or a cached flow field per goal cell. A spatial hash keeps walkers apart.
2. Sim: walkers in loose pairs on the right of their route, dwellers two per cell, airside groups claim seats.
3. Save version 52: the new arrays, defaults from the old positions.
4. Snapshot: one entry per passenger, the cohort sample retired. Renderer draws size 1 entries as before.
5. Tests: the sample tests move to the individual snapshot; a determinism test and a wall crossing test.
