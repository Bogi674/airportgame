import { describe, expect, it } from 'vitest';
import { FIXTURE_KEYS, TERMINAL_CELL_M, WALL, type TerminalGrid } from '../src/shared/business';
import { cellIndex, ensureCells, newGrid, vEdgeIndex } from '../src/shared/terminalOps';
import { buildWalkGraph, type WalkGraph } from '../src/sim/terminal/walkGraph';
import { nearestNode, newSampleCache, walkDistance } from '../src/sim/terminal/walkDistance';
import { ROUTE_OUT, cellAt, routePoint } from '../src/sim/passengers/walkSample';
import { NAV, navIndex } from '../src/sim/terminal/navGrid';
import { buildTestAirport, buildTestTerminal, ownedSim } from './helpers';

function handGrid(x0: number, y0: number, w: number, h: number): TerminalGrid {
  const g = newGrid(1, 0, 0, 0);
  ensureCells(g, x0, y0, x0 + w, y0 + h);
  return g;
}

function setFloor(g: TerminalGrid, x0: number, y0: number, x1: number, y1: number): void {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) g.floor[cellIndex(g, x, y)] = 1;
}

function setVWall(g: TerminalGrid, x: number, y: number, kind: number): void {
  g.vWall[vEdgeIndex(g, x, y)] = kind;
}

function openFloor(): { g: TerminalGrid; wg: WalkGraph } {
  const g = handGrid(0, 0, 40, 20);
  setFloor(g, 0, 0, 40, 20);
  return { g, wg: buildWalkGraph(g) };
}

function splitFloor(door: boolean): { g: TerminalGrid; wg: WalkGraph } {
  const g = handGrid(0, 0, 40, 20);
  setFloor(g, 0, 0, 40, 20);
  for (let y = 0; y < 20; y++) setVWall(g, 20, y, WALL.Wall);
  if (door) setVWall(g, 20, 10, WALL.Door);
  return { g, wg: buildWalkGraph(g) };
}

describe('routePoint', () => {
  it('starts at the from centre, ends at the to centre and grows along the route', () => {
    const { g, wg } = openFloor();
    const cache = newSampleCache(wg);
    const from = nearestNode(wg, cellIndex(g, 3, 3));
    const to = nearestNode(wg, cellIndex(g, 35, 15));
    const out = new Float64Array(ROUTE_OUT);
    expect(routePoint(wg, cache, from, 0, to, 0, out)).toBe(1);
    expect(out[0]).toBe(wg.nodeX[from]! + 0.5);
    expect(out[1]).toBe(wg.nodeY[from]! + 0.5);
    const total = walkDistance(wg, from, to);
    let last = -1;
    for (let s = 0; s < total; s += total / 10) {
      routePoint(wg, cache, from, 0, to, s, out);
      expect(out[5]).toBeGreaterThanOrEqual(last);
      last = out[5]!;
    }
    expect(last).toBeGreaterThan(0);
    expect(routePoint(wg, cache, from, 0, to, total + 5, out)).toBe(0);
    expect(out[0]).toBe(wg.nodeX[to]! + 0.5);
    expect(out[1]).toBe(wg.nodeY[to]! + 0.5);
  });

  it('resuming from the trail node gives the same point as a fresh walk', () => {
    const { g, wg } = openFloor();
    const cache = newSampleCache(wg);
    const from = nearestNode(wg, cellIndex(g, 3, 3));
    const to = nearestNode(wg, cellIndex(g, 35, 15));
    const a = new Float64Array(ROUTE_OUT);
    const b = new Float64Array(ROUTE_OUT);
    const total = walkDistance(wg, from, to);
    routePoint(wg, cache, from, 0, to, total * 0.4, a);
    const node = a[4]!;
    const acc = a[5]!;
    expect(node).not.toBe(from);
    routePoint(wg, cache, from, 0, to, total * 0.7, a);
    expect(routePoint(wg, cache, node, acc, to, total * 0.7, b)).toBe(1);
    expect(Array.from(b)).toEqual(Array.from(a));
  });

  it('passes the door of a split floor', () => {
    const { g, wg } = splitFloor(true);
    const cache = newSampleCache(wg);
    const from = nearestNode(wg, cellIndex(g, 10, 3));
    const to = nearestNode(wg, cellIndex(g, 30, 3));
    const total = walkDistance(wg, from, to);
    const out = new Float64Array(ROUTE_OUT);
    let near = Infinity;
    for (let s = 0; s < total; s += 0.25) {
      routePoint(wg, cache, from, 0, to, s, out);
      near = Math.min(near, Math.hypot(out[0]! - 20, out[1]! - 10.5));
    }
    expect(near).toBeLessThanOrEqual(1);
  });

  it('with the grid, walks around a wall instead of through it (PX1)', () => {
    // A wall from y 0 to 14 at x 20 with an opening below it: the walk graph joins the two sides by an edge
    // whose ends do not see each other, so a straight blend would cut through the wall.
    const g = handGrid(0, 0, 40, 20);
    setFloor(g, 0, 0, 40, 20);
    for (let y = 0; y < 14; y++) setVWall(g, 20, y, WALL.Wall);
    const wg = buildWalkGraph(g);
    const cache = newSampleCache(wg);
    const from = nearestNode(wg, cellIndex(g, 17, 3));
    const to = nearestNode(wg, cellIndex(g, 23, 3));
    const total = walkDistance(wg, from, to);
    const out = new Float64Array(ROUTE_OUT);
    let prevX = -1;
    let prevY = -1;
    for (let s = 0; s < total; s += 0.1) {
      expect(routePoint(wg, cache, from, 0, to, s, out)).toBe(1);
      const x = Math.floor(out[0]!);
      const y = Math.floor(out[1]!);
      // Crossing from column 19 to column 20 is only allowed below the wall.
      if (prevX >= 0 && Math.min(prevX, x) < 20 && Math.max(prevX, x) >= 20) expect(Math.max(prevY, y)).toBeGreaterThanOrEqual(14);
      prevX = x;
      prevY = y;
    }
  });

  it('walks around a row of check in desks, never over a blocked sub cell (PX9)', () => {
    // Desks fill column 20 from row 0 to row 13; the only way across is below them.
    const g = handGrid(0, 0, 40, 20);
    setFloor(g, 0, 0, 40, 20);
    for (let y = 0; y < 14; y++) g.fixture[cellIndex(g, 20, y)] = FIXTURE_KEYS.indexOf('checkIn') + 1;
    const wg = buildWalkGraph(g);
    const cache = newSampleCache(wg);
    const from = nearestNode(wg, cellIndex(g, 17, 5));
    const to = nearestNode(wg, cellIndex(g, 23, 5));
    const total = walkDistance(wg, from, to);
    expect(total).toBeGreaterThan(2 * 9 * TERMINAL_CELL_M);
    const out = new Float64Array(ROUTE_OUT);
    let below = false;
    for (let s = 0; s < total; s += 0.05) {
      expect(routePoint(wg, cache, from, 0, to, s, out)).toBe(1);
      const sub = navIndex(wg.nav, out[0]! * TERMINAL_CELL_M, out[1]! * TERMINAL_CELL_M);
      expect(sub, `at ${s} m`).toBeGreaterThanOrEqual(0);
      expect(wg.nav.kind[sub], `at ${s} m`).not.toBe(NAV.Hard);
      expect(wg.solid[cellIndex(g, Math.floor(out[0]!), Math.floor(out[1]!))], `at ${s} m`).toBe(0);
      if (Math.floor(out[0]!) === 20) below ||= out[1]! >= 14;
    }
    expect(below).toBe(true);
  });

  it('has no route without a door', () => {
    const { g, wg } = splitFloor(false);
    const cache = newSampleCache(wg);
    const from = nearestNode(wg, cellIndex(g, 10, 3));
    const to = nearestNode(wg, cellIndex(g, 30, 3));
    expect(routePoint(wg, cache, from, 0, to, 5, new Float64Array(ROUTE_OUT))).toBe(-1);
  });

  it('rejects invalid ids and finds cells by logical position', () => {
    const { g, wg } = openFloor();
    const cache = newSampleCache(wg);
    const out = new Float64Array(ROUTE_OUT);
    expect(routePoint(wg, cache, -1, 0, 0, 1, out)).toBe(-1);
    expect(routePoint(wg, cache, 0, 0, wg.nodeCount, 1, out)).toBe(-1);
    expect(cellAt(wg, 5, 6)).toBe(cellIndex(g, 5, 6));
    expect(cellAt(wg, -500, 0)).toBe(-1);
  });
});

describe('routePoint over one way edges', () => {
  /** Logical cells a walk from one cell to another passes, sampled every 0.25 m. */
  function walkCells(wg: WalkGraph, fromCell: [number, number], toCell: [number, number]): Set<string> {
    const from = nearestNode(wg, cellAt(wg, fromCell[0], fromCell[1]));
    const to = nearestNode(wg, cellAt(wg, toCell[0], toCell[1]));
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThanOrEqual(0);
    const cache = newSampleCache(wg);
    const out = new Float64Array(ROUTE_OUT);
    const cells = new Set<string>();
    let state = 1;
    for (let s = 0; state === 1; s += 0.25) {
      state = routePoint(wg, cache, from, 0, to, s, out);
      expect(state).toBeGreaterThanOrEqual(0);
      cells.add(`${Math.floor(out[0]!)},${Math.floor(out[1]!)}`);
    }
    return cells;
  }

  /** The zoned test terminal: its walk graph and the logical cells of the security lanes and of the security exit. */
  function zoned(): { wg: WalkGraph; lane: Set<string>; exit: Set<string> } {
    const sim = ownedSim();
    buildTestAirport(sim);
    expect(buildTestTerminal(sim, { security: 1, atc: false })).toEqual([]);
    const g = sim.business.grids[0]!;
    const cellsOf = (key: (typeof FIXTURE_KEYS)[number]): Set<string> => {
      const id = FIXTURE_KEYS.indexOf(key) + 1;
      const out = new Set<string>();
      for (let i = 0; i < g.fixture.length; i++) if (g.fixture[i] === id) out.add(`${g.x0 + (i % g.w)},${g.y0 + Math.floor(i / g.w)}`);
      return out;
    };
    const lane = cellsOf('security');
    const exit = cellsOf('securityExit');
    expect(lane.size).toBeGreaterThan(0);
    expect(exit.size).toBeGreaterThan(0);
    return { wg: sim.business.walkGraphs[0]!, lane, exit };
  }

  const touches = (cells: Set<string>, some: Set<string>): boolean => [...some].some((c) => cells.has(c));

  it('a walk from public to secure passes the lane and never the exit', () => {
    const { wg, lane, exit } = zoned();
    const cells = walkCells(wg, [60, 48], [80, 48]);
    expect(touches(cells, lane)).toBe(true);
    expect(touches(cells, exit)).toBe(false);
  });

  it('a walk from secure to public passes the exit and never the lane', () => {
    const { wg, lane, exit } = zoned();
    const cells = walkCells(wg, [80, 48], [60, 48]);
    expect(touches(cells, exit)).toBe(true);
    expect(touches(cells, lane)).toBe(false);
  });
});
