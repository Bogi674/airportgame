import { describe, expect, it } from 'vitest';
import type { Sim } from '@sim/sim';
import type { TerminalGrid } from '@shared/business';
import { openingAt, openingSpan, type Opening } from '@shared/openings';
import type { TerminalEdit } from '@shared/terminalOps';
import { flipEdit, swingToward, openingAtCursor, openingEdit, openingKindOf, openingPickAt } from '../src/ui/tools/openingTool';
import { buildTestAirport, buildTestTerminal, ownedSim, run } from './helpers';

function terminal(): Sim {
  const sim = ownedSim();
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

const placed = (sim: Sim, x: number): Opening => {
  const g = grid(sim);
  return g.openings[openingAt(g, 1, x, 40)]!;
};

describe('flipOpening (T99)', () => {
  it('toggles the flip of the opening on the clicked edge for free, and undo restores it', () => {
    const sim = terminal();
    expect(edit(sim, { op: 'opening', x0: 50, y0: 40, x1: 52, y1: 40, variant: 2, side: 0, flip: 0 })).toEqual([]);
    const cash = sim.cash;
    // The click lands on the second edge of the large door, which the opening covers too.
    expect(edit(sim, flipEdit({ h: 1, x: 51, y: 40 }))).toEqual([]);
    expect(sim.cash).toBe(cash);
    expect(placed(sim, 50).flip).toBe(1);
    expect(edit(sim, flipEdit({ h: 1, x: 50, y: 40 }))).toEqual([]);
    expect(placed(sim, 50).flip).toBe(0);
    expect(edit(sim, flipEdit({ h: 1, x: 50, y: 40 }))).toEqual([]);
    run(sim, { type: 'undo' });
    expect(placed(sim, 50).flip).toBe(0);
    run(sim, { type: 'redo' });
    expect(placed(sim, 50).flip).toBe(1);
  });

  it('refuses an edge with no opening and charges nothing', () => {
    const sim = terminal();
    const cash = sim.cash;
    expect(edit(sim, flipEdit({ h: 1, x: 50, y: 40 }))).toEqual(['nothingThere']);
    expect(sim.cash).toBe(cash);
  });
});

describe('flipOpening determinism (T99)', () => {
  it('hashes the same over 2000 ticks with a flip in the command log', () => {
    const hashOf = (): number => {
      const sim = terminal();
      expect(edit(sim, { op: 'opening', x0: 50, y0: 40, x1: 51, y1: 40, variant: 1, side: 1, flip: 0 })).toEqual([]);
      expect(edit(sim, flipEdit({ h: 1, x: 50, y: 40 }))).toEqual([]);
      for (let i = 0; i < 2000; i++) sim.step();
      return sim.stateHash();
    };
    expect(hashOf()).toBe(hashOf());
  });
});

describe('opening tool edge pick (T99)', () => {
  it('puts a single opening on the edge under the cursor, horizontal near a horizontal line', () => {
    expect(openingAtCursor({ cx: 10.4, cy: 5.1 }, 1, 0, 0)).toEqual({ h: 1, x: 10, y: 5, kind: 1, side: 0, flip: 0 });
  });

  it('puts a single opening on a vertical edge near a vertical line', () => {
    expect(openingAtCursor({ cx: 7.9, cy: 3.6 }, 0, 1, 1)).toEqual({ h: 0, x: 8, y: 3, kind: 0, side: 1, flip: 1 });
  });

  it('snaps a large opening so both of its edges are under the cursor', () => {
    for (const [cx, first] of [[10.1, 9], [10.4, 9], [10.6, 10], [10.9, 10]] as const) {
      const o = openingAtCursor({ cx, cy: 5.02 }, 2, 0, 0);
      expect(o).toMatchObject({ h: 1, y: 5, x: first });
      const e = openingEdit(o);
      expect(e).toMatchObject({ op: 'opening', x0: first, y0: 5, x1: first + openingSpan(2), y1: 5, variant: 2 });
      // The cursor sits within the two covered edges.
      expect(cx).toBeGreaterThanOrEqual(first);
      expect(cx).toBeLessThanOrEqual(first + 2);
    }
    expect(openingAtCursor({ cx: 3.03, cy: 6.4 }, 5, 0, 0)).toMatchObject({ h: 0, x: 3, y: 5 });
  });

  it('keeps the size when the kind moves between doors and windows', () => {
    expect(openingKindOf(true, 2)).toBe(5);
    expect(openingKindOf(false, 0)).toBe(0);
  });

  it('picks a placed opening within reach of the wall line and nothing farther', () => {
    const sim = terminal();
    expect(edit(sim, { op: 'opening', x0: 50, y0: 40, x1: 52, y1: 40, variant: 2 })).toEqual([]);
    const g = grid(sim);
    expect(openingPickAt(g, { cx: 51.5, cy: 40.1 })).toEqual({ h: 1, x: 50, y: 40 });
    expect(openingPickAt(g, { cx: 51.5, cy: 40.6 })).toBeNull();
    expect(openingPickAt(g, { cx: 52.5, cy: 40 })).toBeNull();
  });
});

describe('swing direction (T99)', () => {
  it('names the compass side a door swings toward from the grid heading', () => {
    expect(swingToward({ headingDeg: 90 }, { h: 1, side: 0 })).toBe('south');
    expect(swingToward({ headingDeg: 90 }, { h: 1, side: 1 })).toBe('north');
    expect(swingToward({ headingDeg: 90 }, { h: 0, side: 0 })).toBe('east');
    expect(swingToward({ headingDeg: 90 }, { h: 0, side: 1 })).toBe('west');
    expect(swingToward({ headingDeg: 0 }, { h: 1, side: 0 })).toBe('east');
  });
});
