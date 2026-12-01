import { describe, expect, it } from 'vitest';
import { BUSINESS } from '@data/index';
import { Sim } from '@sim/sim';
import { FIXTURE_KEYS, WALL, type TerminalGrid } from '@shared/business';
import { OPENING_IDS, type Opening, OPENING_WALL, openingAt, openingCost, openingSpan } from '@shared/openings';
import { growBlocked } from '@shared/fixtureGrow';
import { cellIndex, hEdgeIndex, vEdgeIndex, type TerminalEdit } from '@shared/terminalOps';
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

describe('openings (T97)', { timeout: 60000 }, () => {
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

  describe('door swing no build zone', () => {
    const KIOSK = FIXTURE_KEYS.indexOf('kiosk') + 1;
    const CHECK_IN = FIXTURE_KEYS.indexOf('checkIn') + 1;
    /** An interior edge between rows 44 and 45 at column 60, with floor on both sides. */
    const door = (kind: number, side: 0 | 1): TerminalEdit => ({ op: 'opening', x0: 60, y0: 45, x1: 61, y1: 45, variant: kind, side });
    const kiosk = (y: number): TerminalEdit => ({ op: 'fixture', x0: 60, y0: y, x1: 61, y1: y + 1, variant: KIOSK });
    const prop = (sim: Sim, y: number, asset = 'bench.beam3'): string[] => run(sim, { type: 'placeProp', building: grid(sim).id, asset, x: 120, y, rot: 0 });

    it('blocks fixtures and props on the swing side only, and side 1 flips it', () => {
      for (const side of [0, 1] as const) {
        const sim = terminal();
        expect(edit(sim, door(0, side))).toEqual([]);
        const near = side === 0 ? 45 : 44;
        const far = side === 0 ? 44 : 45;
        expect(edit(sim, kiosk(near))).toEqual(['swingBlocked']);
        expect(prop(sim, side === 0 ? 90.5 : 89)).toEqual(['propBlocksDoor']);
        expect(edit(sim, kiosk(far))).toEqual([]);
      }
    });

    it('lets a large door and every window leave the floor free', () => {
      const sim = terminal();
      [2, 3, 4, 5].forEach((kind, i) => {
        const x = 56 + i * 4;
        expect(edit(sim, { ...door(kind, 0), x0: x, x1: x + 1 })).toEqual([]);
        expect(edit(sim, { ...kiosk(45), x0: x, x1: x + 1 })).toEqual([]);
      });
    });

    it('refuses a small prop inside a swing that covers too little of its cell to block the door', () => {
      const sim = terminal();
      expect(edit(sim, door(0, 0))).toEqual([]);
      expect(prop(sim, 90.5, 'washroom.trash')).toEqual(['swingBlocked']);
      expect(prop(sim, 94, 'washroom.trash')).toEqual([]);
    });

    it('refuses a door whose swing covers an existing prop or fixture', () => {
      const sim = terminal();
      expect(prop(sim, 90.5)).toEqual([]);
      expect(edit(sim, door(1, 0))).toEqual(['swingBlocked']);
      const other = terminal();
      expect(edit(other, kiosk(45))).toEqual([]);
      expect(edit(other, door(1, 0))).toEqual(['swingBlocked']);
    });

    it('stops a level 1 check in desk from growing into a swing', () => {
      const sim = terminal();
      expect(edit(sim, { op: 'fixture', x0: 60, y0: 46, x1: 61, y1: 47, variant: CHECK_IN, rot: 0 })).toEqual([]);
      // A door.s on the edge above cell (61, 46) swings down over the cell the desk would grow into.
      expect(edit(sim, { op: 'opening', x0: 61, y0: 46, x1: 62, y1: 46, variant: 0, side: 0 })).toEqual([]);
      const g = grid(sim);
      expect(growBlocked(g, cellIndex(g, 60, 46), 2)).toContainEqual([61, 46]);
      expect(run(sim, { type: 'upgradeFixture', building: g.id, x: 60, y: 46 })).toEqual(['needsRoomRight']);
      expect(grid(sim).fixtureLevel[cellIndex(g, 60, 46)]).toBe(1);
    });

    it('refuses a door whose swing covers a bag chute, also of a check in desk saved with code 0', () => {
      for (const legacy of [false, true]) {
        const sim = terminal();
        expect(edit(sim, { op: 'fixture', x0: 60, y0: 46, x1: 61, y1: 47, variant: CHECK_IN, rot: 0 })).toEqual([]);
        // The chute of a desk at (60, 46) facing rot 0 is the empty cell (60, 45).
        if (legacy) grid(sim).fixtureRot[cellIndex(grid(sim), 60, 46)] = 0;
        expect(grid(sim).fixture[cellIndex(grid(sim), 60, 45)]).toBe(0);
        expect(edit(sim, door(0, 0))).toEqual(['swingBlocked']);
        expect(edit(sim, door(1, 0))).toEqual(['swingBlocked']);
      }
    });

    it('refuses a rotated fixture whose bag chute lands on a swing', () => {
      const sim = terminal();
      expect(edit(sim, door(0, 0))).toEqual([]);
      const desk = (rot: 0 | 2): TerminalEdit => ({ op: 'fixture', x0: 60, y0: 46, x1: 61, y1: 47, variant: CHECK_IN, rot });
      expect(edit(sim, desk(0))).toEqual(['swingBlocked']);
      expect(edit(sim, desk(2))).toEqual([]);
    });
  });
});
