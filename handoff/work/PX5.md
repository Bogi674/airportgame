# PX5 work notes

Slices (recipes R1, R2, R3, R6, R7, R8, R9):

1. Shared and sim data: `src/shared/queueLines.ts` (type, validation, bank, spots), grid field, data block, commands, undo patch, hash, save 46 with belt migration. Tests.
2. Service nodes: lines from queue lines, bank lead, shared queue in serviceJoin, serviceUpdate, serviceWait; stub for desks without a line. Determinism test.
3. People sample: bank queue along the line, stub overflow behind its end.
4. Render: belts along lines.
5. UI: Queue line tool, popup removal, bulldoze, strings, docs.
6. Close: architecture decisions, roadmap, delete spec and notes.
