import { describe, expect, it } from 'vitest';
import { FIXTURE_CATALOG } from '@data/index';
import { TERMINAL_CELL_M, type TerminalGrid } from '@shared/business';
import { fixtureWalkRects } from '@shared/fixtureKit';
import type { MeterRect } from '@shared/openings';
import { cellIndex, cellOf, fixtureCells } from '@shared/terminalOps';
import { flowStep } from '@shared/terminalZones';
import { grid, put } from './zoningGrid';

const SECURITY_L1_WALK = [
  [0, 2.3, 13.6, 3.5],
  [13.6, 2.3, 16, 2.9],
];

/** Bounding box in grid meters of the cells of the fixture whose anchor is cell (x, y). */
function footprintBox(g: TerminalGrid, anchor: number): MeterRect {
  const cells = fixtureCells(g, anchor).map((c) => cellOf(g, c));
  const C = TERMINAL_CELL_M;
  return {
    x0: Math.min(...cells.map((c) => c.x)) * C,
    y0: Math.min(...cells.map((c) => c.y)) * C,
    x1: (Math.max(...cells.map((c) => c.x)) + 1) * C,
    y1: (Math.max(...cells.map((c) => c.y)) + 1) * C,
  };
}

/** Compares rectangles field by field to 1e-6 m. */
function expectRects(actual: MeterRect[], expected: MeterRect[]): void {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((e, i) => {
    expect(actual[i].x0).toBeCloseTo(e.x0, 6);
    expect(actual[i].y0).toBeCloseTo(e.y0, 6);
    expect(actual[i].x1).toBeCloseTo(e.x1, 6);
    expect(actual[i].y1).toBeCloseTo(e.y1, 6);
  });
}

describe('fixture walk rectangles', () => {
  it('reads the security lane level 1 walk from the catalog', () => {
    expect(FIXTURE_CATALOG.assets.find((a) => a.id === 'security.l1')?.walk).toEqual(SECURITY_L1_WALK);
  });

  for (const rot of [0, 1, 2, 3] as const) {
    it(`keeps the security lane walk inside its footprint at rotation ${rot}`, () => {
      const g: TerminalGrid = grid(40, 40);
      put(g, 'security', 16, 16, rot);
      const anchor = cellIndex(g, 16, 16);
      const rects = fixtureWalkRects(g, anchor);
      const box = footprintBox(g, anchor);
      expect(rects).toHaveLength(SECURITY_L1_WALK.length);
      for (const r of rects) {
        expect(r.x0).toBeGreaterThanOrEqual(box.x0 - 1e-9);
        expect(r.y0).toBeGreaterThanOrEqual(box.y0 - 1e-9);
        expect(r.x1).toBeLessThanOrEqual(box.x1 + 1e-9);
        expect(r.y1).toBeLessThanOrEqual(box.y1 + 1e-9);
      }
    });

    it(`spans the 1.2 m lane across the flow at rotation ${rot}`, () => {
      const g: TerminalGrid = grid(40, 40);
      put(g, 'security', 16, 16, rot);
      const anchor = cellIndex(g, 16, 16);
      const [fx] = flowStep(g.fixtureRot[anchor]);
      const lane = fixtureWalkRects(g, anchor)[0];
      const across = fx !== 0 ? lane.y1 - lane.y0 : lane.x1 - lane.x0;
      expect(across).toBeCloseTo(1.2, 9);
    });
  }

  it('places the security lane walk at rotation 0 with its flow toward low y', () => {
    const g: TerminalGrid = grid(40, 40);
    put(g, 'security', 16, 16, 0);
    expectRects(fixtureWalkRects(g, cellIndex(g, 16, 16)), [
      { x0: 34.3, y0: 34.4, x1: 35.5, y1: 48 },
      { x0: 34.3, y0: 32, x1: 34.9, y1: 34.4 },
    ]);
  });

  it('places the security lane walk at rotation 1 with its flow toward high x', () => {
    const g: TerminalGrid = grid(40, 40);
    put(g, 'security', 16, 16, 1);
    expectRects(fixtureWalkRects(g, cellIndex(g, 16, 16)), [
      { x0: 18, y0: 34.3, x1: 31.6, y1: 35.5 },
      { x0: 31.6, y0: 34.3, x1: 34, y1: 34.9 },
    ]);
  });

  it('gives a passport desk a 0.7 m walk', () => {
    const g: TerminalGrid = grid(20, 20);
    put(g, 'passport', 4, 4, 0, 1);
    const rects = fixtureWalkRects(g, cellIndex(g, 4, 4));
    expect(rects.length).toBeGreaterThan(0);
    expect(rects[0].x1 - rects[0].x0).toBeCloseTo(0.7, 9);
  });

  it('gives a check in desk no walk', () => {
    const g: TerminalGrid = grid(20, 20);
    put(g, 'checkIn', 4, 4, 0, 1);
    expect(fixtureWalkRects(g, cellIndex(g, 4, 4))).toEqual([]);
  });
});
