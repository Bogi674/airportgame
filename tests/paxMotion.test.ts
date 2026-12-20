import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '@data/aircraft';
import { PROFILES } from '@data/index';
import { WALL, TERMINAL_CELL_M, type TerminalGrid } from '@shared/business';
import { cellIndex, ensureCells, newGrid } from '@shared/terminalOps';
import { PAX_MODE, PassengerStore } from '@sim/passengers/passengers';
import { PaxMotion, cellOf, fillNavField, navSees, navSeesPoints, navStep } from '@sim/passengers/paxMotion';
import { Stage } from '@sim/passengers/journeys';
import type { ServiceNodes } from '@sim/terminal/serviceNodes';
import { Sim } from '@sim/sim';
import { NAV, buildNavGrid, navIndex, navPlain, navStandAt, rebuildNavPass, type NavGrid } from '@sim/terminal/navGrid';
import { buildTestAirport, buildTestTerminal, OPTIONS, ownedSim } from './helpers';

const MOTION = PROFILES.paxMotion;
/** Cells of the crowd past a line's end the test walks, two passengers to each. */
const CROWD_PAIRS = 4;
const WIDE = AIRCRAFT.findIndex((a) => a.id === 'a320neo');
const LEFT = 0;
const RIGHT = 1;
const UP = 2;
const DOWN = 3;

/** A 10 by 10 room whose cells 0..9 are split by a wall on the vertical edge left of x 5, open on rows 8 and 9. */
function wallRoom(): { grid: TerminalGrid; at: (x: number, y: number) => number } {
  const grid = newGrid(1, 0, 0, 0);
  ensureCells(grid, 0, 0, 24, 24);
  for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) grid.floor[cellIndex(grid, x, y)] = 1;
  for (let y = 0; y < 8; y++) grid.vWall[(y - grid.y0) * (grid.w + 1) + (5 - grid.x0)] = WALL.Wall;
  // A separate cell with no floor link to the room, for the unreachable case.
  grid.floor[cellIndex(grid, 20, 20)] = 1;
  return { grid, at: (x, y) => (y - grid.y0) * grid.w + (x - grid.x0) };
}

/** Array sub cell at the logical meters (x, y) of a grid's navigation grid. */
function sub(n: NavGrid, x: number, y: number): number {
  return navIndex(n, x, y);
}

describe('passenger motion on a grid', () => {
  it('stops at a wall, sees nothing through it, routes through the gap and marks the rest unreachable', () => {
    const { grid } = wallRoom();
    const n = buildNavGrid(grid);
    // Cell 4 spans x 8 to 10 m and cell 5 x 10 to 12 m; the wall runs between them on rows 0 to 7 (y 0 to 16 m).
    const a = sub(n, 9.75, 5.25);
    const b = sub(n, 10.25, 5.25);
    expect(navStep(n, grid, a, RIGHT, b)).toBe(false);
    expect(navStep(n, grid, b, LEFT, a)).toBe(false);
    expect(navStep(n, grid, a, UP, sub(n, 9.75, 4.75))).toBe(true);
    expect(navStep(n, grid, sub(n, 9.75, 17.25), RIGHT, sub(n, 10.25, 17.25))).toBe(true);
    expect(navSees(n, grid, a, b, b, MOTION.sightSubs)).toBe(false);
    expect(navSees(n, grid, sub(n, 8.25, 17.25), sub(n, 12.25, 17.25), sub(n, 12.25, 17.25), MOTION.sightSubs)).toBe(true);
    const dist = new Uint16Array(n.w * n.h);
    const queue = new Int32Array(n.w * n.h);
    fillNavField(n, grid, b, dist, queue);
    expect(dist[b]).toBe(0);
    expect(dist[sub(n, 12.25, 5.25)]).toBe(1);
    // From the left of the wall the way is down to row 8, through the gap and back up: longer than the straight line.
    expect(dist[a]).toBeGreaterThan(8);
    expect(dist[sub(n, 0.25, 0.25)]).toBeGreaterThan(dist[a]!);
    expect(dist[sub(n, 40.25, 40.25)]).toBe(0xffff);
    expect(dist[sub(n, 6.25, 6.25)]).not.toBe(0xffff);
  });

  it('keeps a wall between two cells that only touch a wall edge', () => {
    const { grid } = wallRoom();
    const n = buildNavGrid(grid);
    for (let y = 0; y < 8; y++) {
      const a = sub(n, 9.75, y * 2 + 0.75);
      const b = sub(n, 10.25, y * 2 + 0.75);
      expect(navStep(n, grid, a, RIGHT, b)).toBe(false);
      expect(navSees(n, grid, a, b, b, MOTION.sightSubs)).toBe(false);
    }
  });
});

/** A terminal with departing groups, so passengers walk, queue and wait. */
function busySim(seed = 'MOTION'): Sim {
  const sim = ownedSim(seed);
  buildTestAirport(sim);
  expect(buildTestTerminal(sim, { checkIn: 2, security: 1, gateDesk: 2 })).toEqual([]);
  expect(sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 100, 0, 6000, -1)).toBeGreaterThanOrEqual(0);
  return sim;
}

describe('passenger motion in the sim', () => {
  it('moves each passenger at most its catch up reach a tick and one allowed sub cell step at a time', () => {
    const sim = busySim();
    const s = sim.journeys.passengers;
    const cap = s.cap;
    const px = new Float32Array(cap);
    const py = new Float32Array(cap);
    const pg = new Int16Array(cap).fill(-1);
    const was = new Uint8Array(cap);
    const navs = new Map<number, NavGrid>();
    // A slot freed and given to a new passenger within one tick keeps its flags, so the seed tells the two apart.
    const seed = new Uint32Array(cap);
    let steps = 0;
    for (let t = 0; t < 3000; t++) {
      sim.step();
      for (let q = 0; q < s.hi; q++) {
        const shown = s.mode[q] !== PAX_MODE.Free && s.shown[q] === 1;
        if (shown && was[q] === 1 && pg[q] === s.pgrid[q] && seed[q] === s.seed[q]) {
          const dx = s.x[q]! - px[q]!;
          const dy = s.y[q]! - py[q]!;
          // A walker placed inside its body radius of an edge it may not cross is pushed back out at once, by at most the radius.
          const limit = s.speed[q]! * MOTION.catchUpMax * 0.1 + MOTION.sepMaxM + MOTION.bodyRadiusM + 0.01;
          expect(Math.hypot(dx, dy), `passenger ${q} at tick ${sim.tick}`).toBeLessThanOrEqual(limit);
          const grid = sim.business.grids[s.pgrid[q]!]!;
          let n = navs.get(grid.id);
          if (!n) navs.set(grid.id, (n = buildNavGrid(grid)));
          const from = navIndex(n, px[q]!, py[q]!);
          const to = navIndex(n, s.x[q]!, s.y[q]!);
          const arrived = s.x[q] === s.gx[q] && s.y[q] === s.gy[q];
          if (from >= 0 && to >= 0 && from !== to && !arrived) {
            const goal = navIndex(n, s.gx[q]!, s.gy[q]!);
            const fx = from % n.w;
            const fy = (from - fx) / n.w;
            const tx = to % n.w;
            const ty = (to - tx) / n.w;
            expect(Math.abs(tx - fx)).toBeLessThanOrEqual(1);
            expect(Math.abs(ty - fy)).toBeLessThanOrEqual(1);
            if (tx !== fx) expect(navStep(n, grid, from, tx > fx ? RIGHT : LEFT, goal), `passenger ${q} x step at tick ${sim.tick}`).toBe(true);
            // A diagonal move steps across the column edge first, then the row edge from the new column.
            if (ty !== fy) expect(navStep(n, grid, fy * n.w + tx, ty > fy ? DOWN : UP, goal), `passenger ${q} y step at tick ${sim.tick}`).toBe(true);
            steps++;
          }
        }
        was[q] = shown ? 1 : 0;
        px[q] = s.x[q]!;
        py[q] = s.y[q]!;
        pg[q] = s.pgrid[q]!;
        seed[q] = s.seed[q]!;
      }
    }
    expect(steps).toBeGreaterThan(0);
  }, 120000);

  it('gives equal hashes for equal runs, and a save at tick 1000 resumes to the uninterrupted hash', () => {
    const a = busySim();
    const b = busySim();
    let saved: unknown;
    for (let t = 0; t < 2000; t++) {
      a.step();
      b.step();
      if (t === 999) saved = JSON.parse(JSON.stringify(a.serialize()));
    }
    expect(a.journeys.passengers.live).toBeGreaterThan(0);
    expect(b.stateHash()).toBe(a.stateHash());
    const c = new Sim(a.seed, OPTIONS);
    c.restore(saved);
    for (let t = 1000; t < 2000; t++) c.step();
    expect(c.stateHash()).toBe(a.stateHash());
  }, 120000);

  it('resumes to the uninterrupted hash from saves on and beside a wheel beat, when groups are about to show', () => {
    const a = busySim('MOTION-BEAT');
    const saves = new Map<number, unknown>();
    for (let t = 0; t < 1700; t++) {
      a.step();
      if (t >= 1199 && t % 100 === 99) saves.set(t, JSON.parse(JSON.stringify(a.serialize())));
      if (t >= 1200 && t % 100 === 0) saves.set(t, JSON.parse(JSON.stringify(a.serialize())));
    }
    expect(saves.size).toBeGreaterThan(0);
    for (const [t, save] of saves) {
      const c = new Sim(a.seed, OPTIONS);
      c.restore(save);
      for (let u = t + 1; u < 1700; u++) c.step();
      expect(c.stateHash(), `resumed after tick ${t}`).toBe(a.stateHash());
    }
  }, 240000);
});

describe('passenger store before the movement fields', () => {
  it('loads a save without goals with every goal and waypoint on the position and live slots shown', () => {
    const s = new PassengerStore();
    for (let i = 0; i < 6; i++) {
      const p = i;
      s.claim(p);
      s.x[p] = i * 1.5;
      s.y[p] = -i * 0.5;
      s.heading[p] = i;
    }
    s.release(2);
    const save = JSON.parse(JSON.stringify(s.saveState())) as { arrays: Record<string, string> };
    for (const k of ['gx', 'gy', 'gHead', 'wx', 'wy', 'pgrid', 'shown', 'seat']) delete save.arrays[k];
    const t = new PassengerStore();
    t.loadState(save as never);
    for (let p = 0; p < t.hi; p++) {
      if (t.mode[p] === PAX_MODE.Free) continue;
      expect(t.gx[p]).toBe(t.x[p]);
      expect(t.gy[p]).toBe(t.y[p]);
      expect(t.wx[p]).toBe(t.x[p]);
      expect(t.wy[p]).toBe(t.y[p]);
      expect(t.gHead[p]).toBe(t.heading[p]);
      expect(t.shown[p]).toBe(1);
    }
  });
});

/** The private parts of the journeys the tests below call, as the sim itself calls them. */
interface CohortsInner {
  route: Float64Array;
  queueSpot(g: number, t: ServiceNodes, k: number, j: number): void;
  queuedPassengers(t: ServiceNodes, k: number): number;
  hide(q: number): void;
  seatFree(g: number, i: number): boolean;
  dwellGroup(c: number, g: number, ax: number, ay: number): void;
  dwellMask: Uint8Array;
  motion: PaxMotion;
}

function inner(sim: Sim): CohortsInner {
  return sim.journeys as unknown as CohortsInner;
}

describe('queue crowd and waiting places', () => {
  it('puts the passengers past a full line on open cells that are no nearer the desk than the line end, two to a cell', () => {
    const sim = busySim();
    const g = sim.business.grids[0]!;
    const t = sim.business.serviceTable(g.id)!;
    const co = inner(sim);
    co.motion.sync(sim.business.walkVersion, sim.business.grids);
    const nav = co.motion.nav(0)!;
    let checked = 0;
    for (let k = 0; k < t.count; k++) {
      const len = t.qLineLen[k]!;
      if (len === 0) continue;
      const lb = k * t.slots;
      const ex = Math.floor(t.qLineX[lb + len - 1]!);
      const ey = Math.floor(t.qLineY[lb + len - 1]!);
      const bx = ex - (len > 1 ? Math.floor(t.qLineX[lb]!) : t.lx[k]!);
      const by = ey - (len > 1 ? Math.floor(t.qLineY[lb]!) : t.ly[k]!);
      const cells = new Set<number>();
      for (let o = 0; o < 2 * CROWD_PAIRS; o++) {
        co.queueSpot(0, t, k, len + o);
        const x = Math.floor(co.route[0]!);
        const y = Math.floor(co.route[1]!);
        const cell = (y - g.y0) * g.w + (x - g.x0);
        expect(navStandAt(nav, co.route[0]! * TERMINAL_CELL_M, co.route[1]! * TERMINAL_CELL_M), `crowd spot ${o} of node ${k}`).toBe(true);
        expect(t.lineMask[cell]).not.toBe(1);
        expect((x - ex) * bx + (y - ey) * by).toBeGreaterThanOrEqual(0);
        // The two of a cell stand apart, one each side of its centre.
        expect(Math.abs(co.route[0]! - (x + 0.5))).toBeCloseTo(MOTION.dwellPairM / TERMINAL_CELL_M, 6);
        if ((o & 1) === 1) expect(cells.has(cell)).toBe(true);
        else expect(cells.has(cell)).toBe(false);
        cells.add(cell);
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('picks no dwell spot or crowd spot on a sub cell a passenger may not stand on, with desks and props in the hall', () => {
    const sim = busySim('MOTION-STAND');
    const s = sim.journeys.passengers;
    const co = inner(sim);
    let dwellers = 0;
    for (let tick = 0; tick < 3000; tick++) {
      sim.step();
      if (tick % 100 !== 99) continue;
      for (let q = 0; q < s.hi; q++) {
        if (s.mode[q] !== PAX_MODE.Dwelling || s.shown[q] !== 1 || s.pgrid[q] < 0) continue;
        const nav = co.motion.nav(s.pgrid[q]!)!;
        const at = navIndex(nav, s.gx[q]!, s.gy[q]!);
        dwellers++;
        expect(at >= 0 && navPlain(nav, at), `dwell goal of passenger ${q} at tick ${tick}`).toBe(true);
      }
    }
    expect(dwellers).toBeGreaterThan(0);
    const t = sim.business.serviceTable(sim.business.grids[0]!.id)!;
    const nav = co.motion.nav(0)!;
    for (let k = 0; k < t.count; k++) {
      if (t.qLineLen[k] === 0) continue;
      for (let o = 0; o < 24; o++) {
        co.queueSpot(0, t, k, t.qLineLen[k]! + o);
        expect(navStandAt(nav, co.route[0]! * TERMINAL_CELL_M, co.route[1]! * TERMINAL_CELL_M), `crowd spot ${o} of node ${k}`).toBe(true);
      }
    }
  }, 120000);

  it('counts one passenger per queue entry in the rank behind a queue', () => {
    const sim = busySim();
    for (let tick = 0; tick < 1500; tick++) sim.step();
    const co = sim.journeys;
    let c = -1;
    for (let i = 0; i < co.hi && c < 0; i++) if (co.stage[i] !== Stage.Free) c = i;
    expect(c).toBeGreaterThanOrEqual(0);
    const fake = {
      slots: 4,
      qCount: Int32Array.of(2),
      qHead: Int32Array.of(0),
      qPax: Int32Array.of(c, co.paxBase + 3, -1, -1),
    } as unknown as ServiceNodes;
    expect(inner(sim).queuedPassengers(fake, 0)).toBe(2);
  });

  it('frees the seat of a passenger it hides', () => {
    const sim = busySim();
    const s = sim.journeys.passengers;
    let q = -1;
    for (let tick = 0; tick < 6000 && q < 0; tick++) {
      sim.step();
      for (let p = 0; p < s.hi && q < 0; p++) if (s.mode[p] === PAX_MODE.Seated && s.seat[p]! >= 0 && s.shown[p] === 1) q = p;
    }
    expect(q, 'nobody sat down').toBeGreaterThanOrEqual(0);
    const seat = s.seat[q]!;
    const g = s.pgrid[q]!;
    expect(inner(sim).seatFree(g, seat)).toBe(false);
    inner(sim).hide(q);
    expect(s.shown[q]).toBe(0);
    expect(s.seat[q]).toBe(-1);
    expect(inner(sim).seatFree(g, seat)).toBe(true);
  }, 120000);

  it('starts groups of one anchor on different spots of its ring', () => {
    const sim = busySim();
    for (let tick = 0; tick < 1500; tick++) sim.step();
    const co = sim.journeys;
    const s = co.passengers;
    const spread = PROFILES.paxMotion.dwellSpreadSpots;
    const picked: number[] = [];
    for (let c = 0; c < co.hi && picked.length < 2; c++) {
      if (co.stage[c] === Stage.Free || co.stage[c] === Stage.Airside || !co.spawned(c) || co.passengers.visit[c]! !== 0 || 1 !== 1) continue;
      if (picked.length === 1 && (c % spread) === (picked[0]! % spread)) continue;
      picked.push(c);
    }
    expect(picked).toHaveLength(2);
    const g = co.building[picked[0]!]!;
    const grid = sim.business.grids[g]!;
    const wg = sim.business.walkGraphs[g]!;
    const goals: string[] = [];
    // An anchor on open floor of the first group's own walk.
    const q0 = picked[0]!;
    const a = cellOf(grid, s.x[q0]!, s.y[q0]!);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(grid.floor[a]! > 0 && wg.blocked[a] === 0 && grid.fixture[a] === 0).toBe(true);
    const ax = (a % grid.w) + grid.x0;
    const ay = (a - (a % grid.w)) / grid.w + grid.y0;
    for (const c of picked) {
      inner(sim).dwellMask[c] = 0xff;
      inner(sim).dwellGroup(c, g, ax, ay);
      const q = c;
      goals.push(`${s.gx[q]},${s.gy[q]}`);
    }
    expect(goals[0]).not.toBe(goals[1]);
  }, 60000);
});

describe('walkers on one spot', () => {
  it('come apart to at least the separation gap and stay there', () => {
    const { grid } = wallRoom();
    const s = new PassengerStore();
    const motion = new PaxMotion(s.cap);
    motion.sync(1, [grid]);
    const spot = (2 * 3 + 1) * TERMINAL_CELL_M;
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) {
      const q = i;
      s.claim(q);
      ids.push(q);
      s.mode[q] = PAX_MODE.Dwelling;
      s.x[q] = s.gx[q] = s.wx[q] = spot;
      s.y[q] = s.gy[q] = s.wy[q] = spot;
      s.pgrid[q] = 0;
      s.shown[q] = 1;
      s.speed[q] = 1.2;
    }
    for (let tick = 0; tick < 300; tick++) motion.step(tick, s, [grid]);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i]!;
        const b = ids[j]!;
        expect(Math.hypot(s.x[a]! - s.x[b]!, s.y[a]! - s.y[b]!)).toBeGreaterThanOrEqual(MOTION.separationM - 0.05);
      }
    }
  });
});

describe('walkers arriving on one spot', () => {
  it('come apart from their arrival and never stand closer than the separation gap', () => {
    const { grid } = wallRoom();
    const s = new PassengerStore();
    const motion = new PaxMotion(s.cap);
    motion.sync(1, [grid]);
    const spot = (2 * 3 + 1) * TERMINAL_CELL_M;
    const starts = [spot - 3, spot - 4.2];
    for (let q = 0; q < starts.length; q++) {
      s.claim(q);
      s.mode[q] = PAX_MODE.Walking;
      s.x[q] = s.wx[q] = starts[q]!;
      s.y[q] = s.wy[q] = spot;
      s.gx[q] = spot;
      s.gy[q] = spot;
      s.pgrid[q] = 0;
      s.shown[q] = 1;
      s.speed[q] = 1.2;
    }
    let arrived = -1;
    let least = Infinity;
    for (let tick = 0; tick < 200; tick++) {
      motion.step(tick, s, [grid]);
      const both = [0, 1].every((q) => Math.hypot(s.gx[q]! - s.x[q]!, s.gy[q]! - s.y[q]!) <= MOTION.settleDwellM);
      if (both && arrived < 0) arrived = tick;
      if (arrived >= 0 && tick >= arrived + 10) least = Math.min(least, Math.hypot(s.x[0]! - s.x[1]!, s.y[0]! - s.y[1]!));
    }
    expect(arrived, 'nobody arrived').toBeGreaterThanOrEqual(0);
    expect(least).toBeGreaterThanOrEqual(MOTION.separationM - 0.05);
  });
});

describe('spots in sight', () => {
  it('needs a plain sub cell at the spot and a clear line to it', () => {
    const { grid } = wallRoom();
    const n = buildNavGrid(grid);
    expect(navSeesPoints(n, grid, 8.25, 5.25, 9.75, 5.25, MOTION.sightSubs)).toBe(true);
    expect(navSeesPoints(n, grid, 9.75, 5.25, 10.25, 5.25, MOTION.sightSubs)).toBe(false);
    n.owner[sub(n, 9.25, 5.25)] = 3;
    expect(navStandAt(n, 9.25, 5.25)).toBe(false);
    expect(navSeesPoints(n, grid, 8.25, 5.25, 9.25, 5.25, MOTION.sightSubs)).toBe(false);
    expect(navStandAt(n, -50, -50)).toBe(false);
  });
});

describe('fixture cells', () => {
  it('are not left onto a prop or a cell without floor, only onto open floor or another cell of the same walk mask', () => {
    const { grid } = wallRoom();
    const n = buildNavGrid(grid);
    const lane = sub(n, 3.25, 3.25);
    n.owner[lane] = 5;
    const prop = sub(n, 3.75, 3.25);
    n.kind[prop] = NAV.Prop;
    const bare = sub(n, 3.25, 2.75);
    n.kind[bare] = NAV.Hard;
    const other = sub(n, 2.75, 3.25);
    n.owner[other] = 5;
    rebuildNavPass(n, grid);
    expect(navStep(n, grid, lane, RIGHT, other)).toBe(false);
    expect(navStep(n, grid, lane, UP, other)).toBe(false);
    expect(navStep(n, grid, lane, LEFT, other)).toBe(true);
    expect(navStep(n, grid, lane, DOWN, other)).toBe(true);
  });
});
