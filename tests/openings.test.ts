import { describe, expect, it } from 'vitest';
import { BUSINESS } from '@data/index';
import { Sim } from '@sim/sim';
import { WALL, type TerminalGrid } from '@shared/business';
import { OPENING_IDS, type Opening, OPENING_WALL, openingAt, openingCost, openingSpan } from '@shared/openings';
import { hEdgeIndex, vEdgeIndex, type TerminalEdit } from '@shared/terminalOps';
import { buildTestAirport, buildTestTerminal, OPTIONS, ownedSim, run } from './helpers';

function terminal(seed?: string): Sim {
  const sim = ownedSim(seed);
  sim.cash = 50_000_000;
  buildTestAirport(sim);
  expect(buildTestTerminal(sim, { checkIn: 2, security: 1 })).toEqual([]);
  return sim;
}

const grid = (sim: Sim): TerminalGrid => sim.business.grids[0]!;

function edit(sim: Sim, e: TerminalEdit): string[] {
  const g = grid(sim);
  return run(sim, { type: 'terminalBuild', building: g.id, ox: g.ox, oy: g.oy, headingDeg: g.headingDeg, edit: e });
}

/** An opening edit on a horizontal edge of the north wall, which runs along row 40. */
const onNorthWall = (kind: number, x: number): TerminalEdit => ({ op: 'opening', x0: x, y0: 40, x1: x + 1, y1: 40, variant: kind });

/** Openings the test placed: buildTestTerminal paints its own door on row 52, which now has openings too. */
const mine = (g: TerminalGrid): Opening[] => g.openings.filter((o) => !(o.h === 1 && o.y === 52));

const hByte = (g: TerminalGrid, x: number, y: number): number => g.hWall[hEdgeIndex(g, x, y)]!;

describe('openings (T97)', () => {
  it('reads span and price of every kind from the data', () => {
    expect(OPENING_IDS.map((_, k) => openingSpan(k))).toEqual([1, 1, 2, 1, 1, 2]);
    expect(OPENING_IDS.map((_, k) => openingCost(k))).toEqual(OPENING_IDS.map((id) => BUSINESS.terminal.openingCost[id]));
  });

  it('places each kind with its wall bytes on one or two edges and charges the price', () => {
    const sim = terminal();
    OPENING_IDS.forEach((_, kind) => {
      const x = 42 + kind * 4;
      const cash = sim.cash;
      expect(edit(sim, onNorthWall(kind, x))).toEqual([]);
      const g = grid(sim);
      expect(cash - sim.cash).toBe(openingCost(kind));
      expect(hByte(g, x, 40)).toBe(OPENING_WALL[kind]);
      if (openingSpan(kind) === 2) expect(hByte(g, x + 1, 40)).toBe(OPENING_WALL[kind]);
      else expect(hByte(g, x + 1, 40)).toBe(WALL.Wall);
      expect(openingAt(g, 1, x, 40)).toBeGreaterThanOrEqual(0);
    });
    expect(mine(grid(sim))).toHaveLength(OPENING_IDS.length);
  });

  it('places an opening on a vertical edge', () => {
    const sim = terminal();
    expect(edit(sim, { op: 'opening', x0: 60, y0: 45, x1: 60, y1: 46, variant: 1, side: 1, flip: 1 })).toEqual([]);
    const g = grid(sim);
    expect(g.vWall[vEdgeIndex(g, 60, 45)]).toBe(WALL.Door);
    expect(mine(g)).toEqual([{ h: 0, x: 60, y: 45, kind: 1, side: 1, flip: 1 }]);
  });

  it('refuses a large opening when the second edge holds a staff door', () => {
    const sim = terminal();
    expect(edit(sim, { op: 'wall', x0: 51, y0: 40, x1: 52, y1: 40, variant: WALL.StaffDoor })).toEqual([]);
    const cash = sim.cash;
    expect(edit(sim, onNorthWall(2, 50))).toEqual(['needsTwoWallEdges']);
    expect(sim.cash).toBe(cash);
  });

  it('refuses a second opening on a taken edge', () => {
    const sim = terminal();
    expect(edit(sim, onNorthWall(1, 50))).toEqual([]);
    expect(edit(sim, onNorthWall(4, 50))).toEqual(['edgeTaken']);
    expect(edit(sim, onNorthWall(2, 49))).toEqual(['needsTwoWallEdges']);
  });

  it('removes a whole large opening with removeWall on one of its edges', () => {
    const sim = terminal();
    expect(edit(sim, onNorthWall(2, 50))).toEqual([]);
    expect(edit(sim, { op: 'removeWall', x0: 51, y0: 40, x1: 52, y1: 40, variant: 0 })).toEqual([]);
    const g = grid(sim);
    expect(hByte(g, 50, 40)).toBe(WALL.None);
    expect(hByte(g, 51, 40)).toBe(WALL.None);
    expect(mine(g)).toEqual([]);
  });

  it('drops an opening when a wall is painted over it', () => {
    const sim = terminal();
    expect(edit(sim, onNorthWall(2, 50))).toEqual([]);
    expect(edit(sim, { op: 'wall', x0: 50, y0: 40, x1: 51, y1: 40, variant: WALL.Wall })).toEqual([]);
    const g = grid(sim);
    expect(mine(g)).toEqual([]);
    expect(hByte(g, 50, 40)).toBe(WALL.Wall);
    expect(hByte(g, 51, 40)).toBe(WALL.None);
  });

  it('undoes and redoes an opening edit with its bytes and list', () => {
    const sim = terminal();
    const cash = sim.cash;
    expect(edit(sim, onNorthWall(2, 50))).toEqual([]);
    run(sim, { type: 'undo' });
    let g = grid(sim);
    expect(mine(g)).toEqual([]);
    expect(hByte(g, 50, 40)).toBe(WALL.Wall);
    expect(hByte(g, 51, 40)).toBe(WALL.Wall);
    expect(sim.cash).toBe(cash);
    run(sim, { type: 'redo' });
    g = grid(sim);
    expect(mine(g)).toHaveLength(1);
    expect(hByte(g, 51, 40)).toBe(OPENING_WALL[2]);
  });

  it('gives a plain Door wall edit its medium door opening', () => {
    const sim = terminal();
    expect(edit(sim, { op: 'wall', x0: 50, y0: 40, x1: 52, y1: 40, variant: WALL.Door })).toEqual([]);
    expect(mine(grid(sim))).toEqual([
      { h: 1, x: 50, y: 40, kind: 1, side: 0, flip: 0 },
      { h: 1, x: 51, y: 40, kind: 1, side: 0, flip: 0 },
    ]);
  });

  it('removes an opening whose edge lost its floor, and undo restores bytes and list', () => {
    const sim = terminal();
    expect(edit(sim, onNorthWall(2, 50))).toEqual([]);
    expect(edit(sim, { op: 'erase', x0: 51, y0: 40, x1: 52, y1: 41, variant: 0 })).toEqual([]);
    let g = grid(sim);
    expect(mine(g)).toEqual([]);
    expect(hByte(g, 50, 40)).toBe(WALL.None);
    expect(hByte(g, 51, 40)).toBe(WALL.None);
    run(sim, { type: 'undo' });
    g = grid(sim);
    expect(mine(g)).toHaveLength(1);
    expect(hByte(g, 50, 40)).toBe(OPENING_WALL[2]);
    expect(hByte(g, 51, 40)).toBe(OPENING_WALL[2]);
  });

  it('keeps the list sorted by h, y, x whatever the placing order, with the same hash', () => {
    const place = (order: TerminalEdit[]): Sim => {
      const sim = terminal();
      for (const e of order) expect(edit(sim, e)).toEqual([]);
      return sim;
    };
    const a: TerminalEdit = onNorthWall(3, 60);
    const b: TerminalEdit = onNorthWall(3, 50);
    const c: TerminalEdit = { op: 'opening', x0: 60, y0: 45, x1: 60, y1: 46, variant: 3 };
    const first = place([a, b, c]);
    const second = place([c, b, a]);
    const order = mine(grid(first)).map((o) => [o.h, o.y, o.x]);
    expect(order).toEqual([[0, 45, 60], [1, 40, 50], [1, 40, 60]]);
    expect(mine(grid(second))).toEqual(mine(grid(first)));
    expect(second.stateHash()).toBe(first.stateHash());
  });

  it('round trips through a save with an equal state hash', () => {
    const sim = terminal();
    expect(edit(sim, onNorthWall(2, 50))).toEqual([]);
    expect(edit(sim, onNorthWall(5, 60))).toEqual([]);
    const text = JSON.stringify(sim.serialize());
    const copy = new Sim('GOLDEN-0001', OPTIONS);
    copy.restore(JSON.parse(text));
    expect(copy.business.grids[0]!.openings).toEqual(grid(sim).openings);
    expect(copy.stateHash()).toBe(sim.stateHash());
  });

  it('gives every Door byte of a version 46 save a medium door opening', () => {
    const sim = terminal();
    const data = JSON.parse(JSON.stringify(sim.serialize())) as { version: number; business: { grids: Record<string, unknown>[] } };
    data.version = 46;
    for (const sg of data.business.grids) delete sg.openings;
    const copy = new Sim('GOLDEN-0001', OPTIONS);
    copy.restore(data);
    const g = copy.business.grids[0]!;
    // buildTestTerminal paints a door two edges wide at x 70 and 71 on row 52.
    expect(copy.stateHash()).toBe(sim.stateHash());
    expect(g.openings).toEqual([
      { h: 1, x: 70, y: 52, kind: 1, side: 0, flip: 0 },
      { h: 1, x: 71, y: 52, kind: 1, side: 0, flip: 0 },
    ]);
  });

  it('is deterministic over 2000 ticks with openings placed', () => {
    const hashOf = (): number => {
      const sim = terminal('OPEN-0001');
      for (const kind of [0, 1, 3, 5]) expect(edit(sim, onNorthWall(kind, 42 + kind * 4))).toEqual([]);
      for (let i = 0; i < 2000; i++) sim.step();
      return sim.stateHash();
    };
    expect(hashOf()).toBe(hashOf());
  });
});
