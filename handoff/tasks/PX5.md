# PX5 Drawn queue lines

## Goal

Queues stand where the player draws them. The head of every queue is the front cell of a desk, the line runs back along a path the player lays out like a taxiway, and nobody waits in rows beside a desk bank. Answers in `handoff/QUESTIONS.md` under 2026-12-01.

## Read first

`docs/DESIGN_REVISION_5.md`, `docs/TERMINAL_FIXTURES.md` (Queue belts kit item), `src/sim/terminal/serviceNodes.ts` (queueLine, beltLine, linkBelts), `src/sim/cohorts/cohorts.ts` (sampleQueued, walkers to a queue), `handoff/PITFALLS.md`.

## Decisions

1. A queue line is saved on its terminal grid: points in 0.5 m prop steps, head first, plus the price paid.
2. Segments are axis aligned by default; a held key allows free angles. Points lie on the 0.5 m grid.
3. The head must sit on the centre of the front cell of a queue fixture (check in, kiosk, bag drop, security, passport, eGate, gate desk, security exit, customs). The tool snaps to it.
4. A line feeds the bank of its head desk: that desk plus every node of the same kind and mode whose front cell continues the row of front cells beside it. A desk already fed by a line refuses a second line.
5. A bank shares one queue: joining any desk of the bank joins the queue of the lead desk (the lowest node of the bank). Every free desk of the bank takes the next cohort in order.
6. Spots run along the line from the head at the data spacing. Past the drawn end the line goes on single file, straight from the last segment and folding where blocked, as the automatic line does today.
7. A desk without a line keeps a straight stub of `stubCells` cells back from its front. Cohorts past the stub wait in a loose crowd on queue cells behind the stub end, never level with or beside the desk row. An alert asks for a line on desks without one.
8. Belts are drawn along both sides of the line at half the lane width, with posts at the data spacing. Price per meter of line from data, refunded in full on removal.
9. Queue lines do not block the 2 m walking graph in PX5. PX7 makes belts block on its 0.5 m sub grid.
10. Save version 46: every Queue belts prop becomes a queue line of its lanes, with the end nearer a desk front as head, and its price carried over.

## Requirements

1. Data: `business.json` gets a `queueLine` block (pricePerM, laneWidthM, slotM, postStepM, stubCells, maxPoints, headSnapM) with a zod schema.
2. Commands `placeQueueLine { building, pts }` and `removeQueueLine { building, x, y }`, in the shared undo history, hashed, saved.
3. Service nodes take their lines from the queue lines, with shared bank queues, and stubs for desks without one.
4. The people sample draws a bank's queue along its line, and the overflow crowd behind a stub end.
5. The renderer draws belts and posts along each line.
6. A Queue line tool in the terminal build menu with a ghost, head snapping, length and price label, and a problem text.
7. Remove through the item popup and the Bulldoze tool.

## Acceptance criteria

* A bank of 4 check in desks with one drawn snake: every queued figure stands on the snake or its single file extension, and no figure stands beside the desks.
* A desk without a line: figures stand on the stub, then behind its end.
* The head of every line is at a desk front, and joining people enter at the far end.
* Old saves load with their belts as lines.
* Determinism test with lines, full `npm run verify` green.
