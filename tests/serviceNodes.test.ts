import { grid, paint, put } from './zoningGrid';
import { describe, expect, it } from 'vitest';
import { ARRIVALS, BUSINESS, PROFILES } from '@data/index';
import { FIXTURE_KEYS, WALL, ZONE, fixtureKey, type FixtureKey, type TerminalGrid } from '../src/shared/business';
import { cellIndex, ensureCells, hEdgeIndex, newGrid, vEdgeIndex } from '../src/shared/terminalOps';
import { buildServiceNodes, expSeries, lnSeries, lognormalFactor, type ServiceNodes } from '../src/sim/terminal/serviceNodes';
import { buildWalkGraph, type WalkGraph } from '../src/sim/terminal/walkGraph';
import { propSpec } from '../src/shared/props';
import { Rng } from '../src/sim/rng';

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

  it('draws a single file line that runs back from the entrance and folds (PX1)', () => {
    const g = grid(20, 20);
    paint(g, 11, 0, 20, 20, ZONE.Secure);
    put(g, 'security', 10, 10, 1);
    const { nodes } = nodesOf(g);
    const slots = nodes.qLineX.length / nodes.count;
    const len = nodes.qLineLen[0]!;
    expect(len).toBe(slots);
    const first = nodes.qCellOffset[0]!;
    expect([nodes.qLineX[0], nodes.qLineY[0]]).toEqual([nodes.qCellX[first], nodes.qCellY[first]]);
    // Straight back to the west edge of the grid, then the line folds and keeps going.
    expect(nodes.qLineX[1]).toBe(1);
    expect(nodes.qLineX[2]).toBe(0);
    expect(nodes.qLineY[1]).toBe(nodes.qLineY[0]);
    const seen = new Set<string>();
    for (let i = 0; i < len; i++) {
      expect(nodes.qLineX[i]).toBeLessThan(11);
      const key = `${nodes.qLineX[i]},${nodes.qLineY[i]}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      if (i > 0) expect(Math.abs(nodes.qLineX[i]! - nodes.qLineX[i - 1]!) + Math.abs(nodes.qLineY[i]! - nodes.qLineY[i - 1]!)).toBe(1);
    }
  });

  it('carries the line along queue belts placed in front of the desk (PX4)', () => {
    const g = grid(20, 20);
    paint(g, 11, 0, 20, 20, ZONE.Secure);
    put(g, 'security', 10, 10, 1);
    expect(propSpec(PROFILES.walkSample.beltAsset)?.size).toEqual([3.9, 2.4]);
    g.props.push({ asset: PROFILES.walkSample.beltAsset, x: 0, y: 22, rot: 0 });
    const { nodes } = nodesOf(g);
    const first = nodes.qCellOffset[0]!;
    expect([nodes.qLineX[0], nodes.qLineY[0]]).toEqual([nodes.qCellX[first], nodes.qCellY[first]]);
    // Lanes of 3 m, a 1.1 m turn and 3 m back, a spot every 1.2 m: six spots after the front cell.
    expect(nodes.qLineLen[0]).toBe(7);
    // The line enters the belts at the open end nearer the desk, the upper lane.
    expect(nodes.qLineX[1]).toBeCloseTo(0.2 / 2 - 0.5, 5);
    expect(nodes.qLineY[1]).toBeCloseTo(22.75 / 2 - 0.5, 5);
    for (let i = 1; i < nodes.qLineLen[0]!; i++) {
      const xm = (nodes.qLineX[i]! + 0.5) * 2;
      const ym = (nodes.qLineY[i]! + 0.5) * 2;
      expect(xm).toBeGreaterThanOrEqual(0);
      expect(xm).toBeLessThanOrEqual(4);
      expect(ym).toBeGreaterThanOrEqual(22);
      expect(ym).toBeLessThanOrEqual(24.5);
      if (i > 1) expect(Math.hypot(nodes.qLineX[i]! - nodes.qLineX[i - 1]!, nodes.qLineY[i]! - nodes.qLineY[i - 1]!) * 2).toBeLessThanOrEqual(1.2 + 1e-5);
    }
  });

  it('turns the belt lanes with the prop and ignores belts too far from any desk (PX4)', () => {
    const g = grid(20, 20);
    paint(g, 11, 0, 20, 20, ZONE.Secure);
    put(g, 'security', 10, 10, 1);
    g.props.push({ asset: PROFILES.walkSample.beltAsset, x: 1, y: 22, rot: 1 });
    const turned = nodesOf(g).nodes;
    expect(turned.qLineLen[0]).toBe(7);
    for (let i = 1; i < 7; i++) {
      const xm = (turned.qLineX[i]! + 0.5) * 2;
      const ym = (turned.qLineY[i]! + 0.5) * 2;
      expect(xm).toBeGreaterThanOrEqual(1);
      expect(xm).toBeLessThanOrEqual(3.5);
      expect(ym).toBeGreaterThanOrEqual(22);
      expect(ym).toBeLessThanOrEqual(26);
    }
    g.props[0] = { asset: PROFILES.walkSample.beltAsset, x: 0, y: 32, rot: 0 };
    const far = nodesOf(g).nodes;
    expect(far.qLineLen[0]).toBe(far.qLineX.length / far.count);
    expect(far.qLineX[1]).toBe(1);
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
