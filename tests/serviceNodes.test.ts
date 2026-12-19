import { grid, paint, put } from './zoningGrid';
import { describe, expect, it } from 'vitest';
import { ARRIVALS, BUSINESS } from '@data/index';
import { FIXTURE_KEYS, WALL, ZONE, fixtureKey, type FixtureKey, type TerminalGrid } from '../src/shared/business';
import { cellIndex, ensureCells, hEdgeIndex, newGrid, vEdgeIndex } from '../src/shared/terminalOps';
import { buildServiceNodes, expSeries, lnSeries, lognormalFactor, serviceJoin, serviceUpdate, serviceWait, type ServiceNodes } from '../src/sim/terminal/serviceNodes';
import { buildWalkGraph, type WalkGraph } from '../src/sim/terminal/walkGraph';
import { fixtureWalkRects } from '../src/shared/fixtureKit';
import { Rng } from '../src/sim/rng';
import { CLOCK_SCALE } from '../src/shared/time';

/** A grid with logical cells from (x0, y0) to (x0 + w, y0 + h), rounded to whole chunks by ensureCells. */
function handGrid(x0: number, y0: number, w: number, h: number): TerminalGrid {
  const g = newGrid(1, 0, 0, 0);
  ensureCells(g, x0, y0, x0 + w, y0 + h);
  return g;
}

/** Sets floor on logical cells from (x0, y0) up to, not including, (x1, y1). */
function setFloor(g: TerminalGrid, x0: number, y0: number, x1: number, y1: number): void {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) g.floor[cellIndex(g, x, y)] = 1;
}

/** Puts a fixture on one logical cell. */
function place(g: TerminalGrid, x: number, y: number, key: FixtureKey): void {
  g.fixture[cellIndex(g, x, y)] = FIXTURE_KEYS.indexOf(key) + 1;
}

/** Puts a two cell fixture with its anchor at (x, y), rot 0, and its tail at (x + 1, y). */
function placeTwo(g: TerminalGrid, x: number, y: number, key: FixtureKey): void {
  const a = cellIndex(g, x, y);
  const t = cellIndex(g, x + 1, y);
  g.fixture[a] = FIXTURE_KEYS.indexOf(key) + 1;
  g.fixtureRot[a] = 1;
  g.fixture[t] = FIXTURE_KEYS.indexOf(key) + 1;
  g.fixtureRot[t] = 5;
}

/** Puts a wall on the vertical edge left of logical cell (x, y). */
function wallLeftOf(g: TerminalGrid, x: number, y: number): void {
  g.vWall[vEdgeIndex(g, x, y)] = WALL.Wall;
}

/** Puts a wall on the horizontal edge above logical cell (x, y). */
function wallAbove(g: TerminalGrid, x: number, y: number): void {
  g.hWall[hEdgeIndex(g, x, y)] = WALL.Wall;
}

/** Nodes for a grid, with its walk graph. */
function nodesOf(g: TerminalGrid): { nodes: ServiceNodes; wg: WalkGraph } {
  const wg = buildWalkGraph(g);
  return { nodes: buildServiceNodes(g, wg), wg };
}

/** Node index whose logical cell is (x, y). */
function nodeAt(nodes: ServiceNodes, x: number, y: number): number {
  for (let k = 0; k < nodes.count; k++) if (nodes.lx[k] === x && nodes.ly[k] === y) return k;
  throw new Error(`no node at ${x},${y}`);
}

/** A 30 by 6 open hall with a row of fixtures on row 2, each on its own cell. */
function fixtureRow(): TerminalGrid {
  const g = handGrid(0, 0, 30, 6);
  setFloor(g, 0, 0, 30, 6);
  place(g, 2, 2, 'checkIn');
  place(g, 4, 2, 'seating');
  place(g, 6, 2, 'belt');
  place(g, 8, 2, 'convenience');
  place(g, 10, 2, 'kiosk');
  placeTwo(g, 12, 2, 'bagDrop');
  place(g, 16, 2, 'passport');
  placeTwo(g, 18, 2, 'gateDesk');
  place(g, 20, 2, 'toilet');
  place(g, 22, 2, 'security');
  return g;
}

describe('service nodes', () => {
  it('has nodes only on the service kinds, in cell order, and none on seating, belt, shops or tails', () => {
    const { nodes } = nodesOf(fixtureRow());
    const keys = Array.from(nodes.kind, (id) => fixtureKey(id));
    expect(keys).toEqual(['checkIn', 'kiosk', 'bagDrop', 'passport', 'gateDesk', 'toilet', 'security']);
    const cells = Array.from(nodes.cell);
    expect(cells).toEqual([...cells].sort((a, b) => a - b));
    expect(nodes.count).toBe(7);
  });

  it('gives an eGate and a customs fixture nodes with the arrival timing and keeps the order of the other kinds', () => {
    const g = fixtureRow();
    place(g, 24, 2, 'eGate');
    placeTwo(g, 26, 2, 'customs');
    const { nodes } = nodesOf(g);
    const keys = Array.from(nodes.kind, (id) => fixtureKey(id));
    expect(keys).toEqual(['checkIn', 'kiosk', 'bagDrop', 'passport', 'gateDesk', 'toilet', 'security', 'eGate', 'customs']);
    const gate = nodeAt(nodes, 24, 2);
    expect(nodes.servers[gate]).toBe(ARRIVALS.service.eGate.servers);
    expect(nodes.meanS[gate]).toBe(ARRIVALS.service.eGate.serviceSeconds);
    const customs = nodeAt(nodes, 26, 2);
    expect(nodes.servers[customs]).toBe(ARRIVALS.service.customs.servers);
    expect(nodes.meanS[customs]).toBe(ARRIVALS.service.customs.serviceSeconds);
  });

  it('takes servers and mean service time from the module data', () => {
    const { nodes } = nodesOf(fixtureRow());
    const toilet = nodeAt(nodes, 20, 2);
    expect(nodes.servers[toilet]).toBe(BUSINESS.modules.toilet.servers);
    expect(nodes.servers[toilet]).toBe(6);
    expect(nodes.meanS[toilet]).toBe(90);
    const security = nodeAt(nodes, 22, 2);
    expect(nodes.servers[security]).toBe(1);
    expect(nodes.meanS[security]).toBe(12);
  });

  it('gives each node the walk node of its cell', () => {
    const { nodes, wg } = nodesOf(fixtureRow());
    for (let k = 0; k < nodes.count; k++) {
      expect(nodes.walkNode[k]).toBeGreaterThanOrEqual(0);
      expect(nodes.walkNode[k]).toBe(wg.cellNode[nodes.cell[k]!]);
    }
    expect(nodes.slots).toBe(BUSINESS.terminal.service.queueSlots);
    expect(Array.from(nodes.serving).every((s) => s === -1)).toBe(true);
    expect(nodes.evictedCount).toBe(0);
    expect(nodes.evicted.length).toBe(0);
  });

  it('counts the open room cells within reach of a check in desk, times 4 square metres', () => {
    const g = handGrid(0, 0, 20, 20);
    setFloor(g, 0, 0, 20, 20);
    place(g, 10, 10, 'checkIn');
    const { nodes } = nodesOf(g);
    // The desk queues on its front side only (T85): cells within 3 steps of the front cell (10, 11), which is step 1,
    // are 1 + 4 + 8 + 12 = 25, less the desk itself and (10, 9) and (10, 8) straight behind it, which only a path
    // through the desk would reach in time: 22.
    expect(nodes.queueCap[0]).toBe(22 * 4);
  });

  it('a wall cuts the queue count', () => {
    const g = handGrid(0, 0, 20, 20);
    setFloor(g, 0, 0, 20, 20);
    place(g, 10, 10, 'checkIn');
    for (let y = 0; y < 20; y++) wallLeftOf(g, 12, y);
    const { nodes } = nodesOf(g);
    // The 22 front side cells less the 4 with x 12 or more beyond the wall: 18.
    expect(nodes.queueCap[0]).toBe(18 * 4);
    expect(nodes.queueCap[0]).toBeLessThan(22 * 4);
  });

  it('security queues at the lane entrance and skips secure cells', () => {
    const g = grid(20, 20);
    paint(g, 11, 0, 20, 20, ZONE.Secure);
    // A 2 by 8 cell lane flowing east (T74): anchor (10, 10) on the exit end, entrance cells (3, 10) and (3, 11).
    put(g, 'security', 10, 10, 1);
    const { nodes } = nodesOf(g);
    // Public cells within 4 steps of an entrance cell, around the lane: 16 above, 16 below, 3 on each lane row to the west.
    expect(nodes.queueCap[0]).toBe(38 * 4);
    const first = nodes.qCellOffset[0]!;
    expect(nodes.qCellX[first]).toBe(2);
    expect(nodes.qCellParent[first]).toBe(-1);
    for (let i = 0; i < nodes.qCellLen[0]!; i++) expect(nodes.qCellX[first + i]).toBeLessThan(11);
  });

  it('draws a short straight stub back from the entrance of a fixture without a drawn line (PX5)', () => {
    const g = grid(20, 20);
    paint(g, 11, 0, 20, 20, ZONE.Secure);
    put(g, 'security', 10, 10, 1);
    const { nodes } = nodesOf(g);
    const len = nodes.qLineLen[0]!;
    expect(len).toBe(Math.min(BUSINESS.queueLine.stubCells, 3));
    const first = nodes.qCellOffset[0]!;
    expect([nodes.qLineX[0], nodes.qLineY[0]]).toEqual([nodes.qCellX[first], nodes.qCellY[first]]);
    for (let i = 1; i < len; i++) {
      expect(nodes.qLineY[i]).toBe(nodes.qLineY[0]);
      expect(nodes.qLineX[i]).toBe(nodes.qLineX[i - 1]! - 1);
    }
  });

  it('carries the queue of a whole desk bank along its drawn line and on past its end (PX5)', () => {
    const g = grid(30, 20);
    for (let x = 4; x < 8; x++) put(g, 'checkIn', x, 5, 0);
    // Head on the front of desk (5, 5), down 2 m, then 6 m to the east.
    g.queueLines.push({ pts: [11, 13, 11, 15, 17, 15], cost: 0 });
    const { nodes } = nodesOf(g);
    const lead = nodeAt(nodes, 4, 5);
    for (let x = 4; x < 8; x++) expect(nodes.qLead[nodeAt(nodes, x, 5)]).toBe(lead);
    expect(nodes.qLineDrawn[lead]).toBe(1);
    expect(nodes.qLineLen[nodeAt(nodes, 6, 5)]).toBe(0);
    // Spots every slotM from the head along the corners.
    expect(nodes.qLineX[lead * nodes.slots]).toBeCloseTo(11 / 2 - 0.5, 5);
    expect(nodes.qLineY[lead * nodes.slots]).toBeCloseTo(13 / 2 - 0.5, 5);
    const step = BUSINESS.queueLine.slotM;
    const drawn = Math.floor(8 / step) + 1;
    for (let i = 1; i < drawn; i++) {
      const d = Math.hypot(nodes.qLineX[lead * nodes.slots + i]! - nodes.qLineX[lead * nodes.slots + i - 1]!, nodes.qLineY[lead * nodes.slots + i]! - nodes.qLineY[lead * nodes.slots + i - 1]!) * 2;
      expect(d).toBeLessThanOrEqual(step + 1e-5);
    }
    // Past the drawn end the line goes on east, one cell at a time, never back level with the desks.
    expect(nodes.qLineLen[lead]).toBeGreaterThan(drawn);
    for (let i = drawn; i < nodes.qLineLen[lead]!; i++) expect(nodes.qLineY[lead * nodes.slots + i]).toBeGreaterThanOrEqual(7);
    // Each desk of the bank still serves at its own front.
    expect([nodes.passX0[nodeAt(nodes, 6, 5)], nodes.passY0[nodeAt(nodes, 6, 5)]]).toEqual([6.5, 6.5]);
    // The bank holds the queue room of all four desks.
    expect(nodes.queueCap[lead]).toBeGreaterThan(nodes.queueCap[nodeAt(nodes, 5, 5)]!);
  });

  it('serves a bank from one shared queue in join order (PX5)', () => {
    const g = grid(30, 20);
    for (let x = 4; x < 7; x++) put(g, 'checkIn', x, 5, 0);
    g.queueLines.push({ pts: [9, 13, 9, 19], cost: 0 });
    const { nodes } = nodesOf(g);
    const a = nodeAt(nodes, 4, 5);
    const c = nodeAt(nodes, 6, 5);
    for (let i = 0; i < 5; i++) expect(serviceJoin(nodes, i % 2 === 0 ? c : a, 100 + i, 1)).toBe(true);
    expect(nodes.qCount[a]).toBe(5);
    expect(nodes.qCount[c]).toBe(0);
    serviceUpdate(nodes, 0, new Rng(1));
    // Three desks take the first three in order.
    expect([nodes.serving[a], nodes.serving[nodeAt(nodes, 5, 5)], nodes.serving[c]]).toEqual([100, 101, 102]);
    expect(nodes.qCount[a]).toBe(2);
    // The wait spreads the two still queued over three desks.
    const left = (Math.max(nodes.busyUntil[a]!, nodes.busyUntil[c]!) * CLOCK_SCALE) / 10;
    expect(serviceWait(nodes, c, 0)).toBeLessThanOrEqual(left + (2 * nodes.meanS[a]!) / 3 + 1e-6);
  });

  it('a fixture boxed in by walls has no queue', () => {
    const g = handGrid(0, 0, 20, 20);
    setFloor(g, 0, 0, 20, 20);
    place(g, 10, 10, 'checkIn');
    wallLeftOf(g, 10, 10);
    wallLeftOf(g, 11, 10);
    wallAbove(g, 10, 10);
    wallAbove(g, 10, 11);
    const { nodes } = nodesOf(g);
    expect(nodes.queueCap[0]).toBe(0);
  });

  it('keeps the queue ring sized by the slot count and the done list by the node count', () => {
    const { nodes } = nodesOf(fixtureRow());
    expect(nodes.qCohort.length).toBe(nodes.count * nodes.slots);
    expect(nodes.qSize.length).toBe(nodes.count * nodes.slots);
    expect(nodes.doneCohort.length).toBe(nodes.count * 16);
    expect(nodes.doneNode.length).toBe(nodes.count * 16);
  });
});

describe('lognormal math', () => {
  it('lnSeries matches Math.log on (0.5, 2]', () => {
    for (let i = 1; i <= 60; i++) {
      const x = 0.5 + (1.5 * i) / 60;
      expect(Math.abs(lnSeries(x) - Math.log(x))).toBeLessThan(1e-9);
    }
  });

  it('expSeries matches Math.exp over a sweep', () => {
    for (let i = 0; i <= 80; i++) {
      const x = -5 + (10 * i) / 80;
      expect(Math.abs(expSeries(x) - Math.exp(x))).toBeLessThan(1e-9);
    }
  });

  it('lognormalFactor has mean 1 and standard deviation cv over 20000 draws', () => {
    const rng = new Rng(20260311);
    const n = 20000;
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const f = lognormalFactor(rng, 0.4);
      sum += f;
      sumSq += f * f;
    }
    const mean = sum / n;
    const sd = Math.sqrt(sumSq / n - mean * mean);
    expect(Math.abs(mean - 1)).toBeLessThan(0.02);
    expect(Math.abs(sd - 0.4)).toBeLessThan(0.4 * 0.05);
  });

  it('the same seed gives the same sequence', () => {
    const a = new Rng(99);
    const b = new Rng(99);
    for (let i = 0; i < 100; i++) expect(lognormalFactor(a, 0.4)).toBe(lognormalFactor(b, 0.4));
  });
});

describe('service nodes on a grid with a negative origin', () => {
  it('reports logical cells from the grid origin and counts the queue there', () => {
    const g = newGrid(1, 0, 0, 0);
    ensureCells(g, -40, -20, 20, 20);
    expect(g.x0).toBeLessThan(0);
    expect(g.y0).toBeLessThan(0);
    for (let y = -10; y < 10; y++) for (let x = -10; x < 10; x++) g.floor[cellIndex(g, x, y)] = 1;
    place(g, -3, 5, 'checkIn');
    const { nodes } = nodesOf(g);
    expect(nodes.count).toBe(1);
    expect(nodes.lx[0]).toBe(-3);
    expect(nodes.ly[0]).toBe(5);
    expect(nodes.queueCap[0]).toBe(22 * 4);
  });
});

describe('service queue expansion stops at fixtures', () => {
  it('a fixture next to the anchor is neither counted nor passed through', () => {
    const g = handGrid(0, 0, 1, 20);
    setFloor(g, 0, 0, 1, 20);
    place(g, 0, 10, 'checkIn');
    place(g, 0, 11, 'seating');
    let { nodes } = nodesOf(g);
    // The desk faces the seat, which stops its front side queue at once in this one column corridor (T85).
    expect(nodes.queueCap[0]).toBe(0);
    place(g, 0, 11, 'checkIn');
    place(g, 0, 10, 'seating');
    ({ nodes } = nodesOf(g));
    // A desk at (0, 11) with the seat behind it queues on rows 12 to 15, its four steps of reach: 4 cells.
    expect(nodes.queueCap[0]).toBe(4 * 4);
  });
});

describe('pass points of a fixture with a walk mask (PX9)', () => {
  it('lie inside a walk rectangle of a security lane level 1, intake before exit', () => {
    const g = grid(40, 40);
    put(g, 'security', 16, 16, 0);
    const { nodes } = nodesOf(g);
    const k = nodes.count > 0 ? nodeAt(nodes, 16, 16) : -1;
    expect(k).toBeGreaterThanOrEqual(0);
    const rects = fixtureWalkRects(g, cellIndex(g, 16, 16));
    expect(rects.length).toBeGreaterThan(0);
    const inside = (x: number, y: number): boolean => rects.some((r) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1);
    const c = 2;
    expect(inside(nodes.passX0[k]! * c, nodes.passY0[k]! * c)).toBe(true);
    expect(inside(nodes.passX1[k]! * c, nodes.passY1[k]! * c)).toBe(true);
    // Rotation 0 flows toward low y.
    expect(nodes.passY1[k]!).toBeLessThan(nodes.passY0[k]!);
  });
});
