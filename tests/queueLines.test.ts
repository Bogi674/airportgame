import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '@data/aircraft';
import { BUSINESS, PROFILES } from '@data/index';
import { TERMINAL_CELL_M, ZONE, type TerminalGrid } from '@shared/business';
import { Sim } from '@sim/sim';
import { PAX_MODE } from '@sim/passengers/passengers';
import { drawnMouthCell } from '@sim/passengers/journeys';
import { MOUTH_BACK_M, frontCentreM, frontNear, lineAt, lineCost, lineLength, lineMouth, linePoint, lineProject, lineSpots, planQueueLine, queueBank, queueFronts } from '@shared/queueLines';
import { grid, paint, put, wall } from './zoningGrid';
import { buildTestAirport, buildTestTerminal, ownedSim, run } from './helpers';

/** A hall with four check in desks side by side on row 5 facing down (rot 0 fronts row 6) and one on its own. */
function bank(): TerminalGrid {
  const g = grid(30, 20);
  for (let x = 4; x < 8; x++) put(g, 'checkIn', x, 5, 0);
  put(g, 'checkIn', 20, 5, 0);
  return g;
}

/** The front whose cell is (x, y). */
function frontAt(g: TerminalGrid, x: number, y: number): number {
  return queueFronts(g).findIndex((f) => f.x === x && f.y === y);
}

describe('queue line geometry (PX5)', () => {
  it('finds desk fronts and groups a row of desks into one bank', () => {
    const g = bank();
    const fronts = queueFronts(g);
    expect(fronts.length).toBe(5);
    const f = frontAt(g, 5, 6);
    expect(f).toBeGreaterThanOrEqual(0);
    expect([fronts[f]!.dx, fronts[f]!.dy]).toEqual([0, 1]);
    expect(queueBank(g, fronts, f).length).toBe(4);
    expect(queueBank(g, fronts, frontAt(g, 20, 6)).length).toBe(1);
  });

  it('measures, prices, samples and hits a line', () => {
    const pts = [11, 13, 11, 17, 15, 17];
    expect(lineLength(pts)).toBeCloseTo(8, 9);
    expect(lineCost(pts)).toBe(Math.round(8 * BUSINESS.queueLine.pricePerM));
    const out = new Float64Array(64);
    const n = lineSpots(pts, 2, 32, out);
    expect(n).toBe(5);
    expect([out[0], out[1], out[4], out[5], out[8], out[9]]).toEqual([11, 13, 11, 17, 15, 17]);
    expect(lineAt([{ pts, cost: 0 }], 11.3, 15)).toBe(0);
    expect(lineAt([{ pts, cost: 0 }], 13, 13)).toBe(-1);
  });

  it('accepts a line headed on a desk front and refuses bad heads, grids, walls and a second line on a bank', () => {
    const g = bank();
    const [hx, hy] = frontCentreM(queueFronts(g)[frontAt(g, 5, 6)]!);
    expect([hx, hy]).toEqual([11, 13]);
    const ok = planQueueLine(g, [hx, hy, hx, 19, 20, 19]);
    expect(ok.problem).toBeNull();
    expect(ok.cost).toBe(lineCost([hx, hy, hx, 19, 20, 19]));
    expect(planQueueLine(g, [hx + 1, hy, hx + 1, 19]).problem?.code).toBe('queueLineHead');
    expect(planQueueLine(g, [hx, hy, hx, 19.2]).problem?.code).toBe('queueLineShape');
    expect(planQueueLine(g, [hx, hy, hx, hy]).problem?.code).toBe('queueLineShape');
    expect(planQueueLine(g, [hx, hy, hx, 60]).problem?.code).toBe('queueLineFloor');
    // Back up into the desk row.
    expect(planQueueLine(g, [hx, hy, hx, 9]).problem?.code).toBe('queueLineBlocked');
    wall(g, true, 5, 8, 2);
    expect(planQueueLine(g, [hx, hy, hx, 19]).problem?.code).toBe('queueLineWall');
    wall(g, true, 5, 8, 0);
    g.queueLines.push({ pts: [hx, hy, hx, 19], cost: 0 });
    const [ox, oy] = frontCentreM(queueFronts(g)[frontAt(g, 7, 6)]!);
    expect(planQueueLine(g, [ox, oy, ox, 19]).problem?.code).toBe('queueLineBankTaken');
    expect(planQueueLine(g, [ox, oy, ox, 19], 0).problem).toBeNull();
    expect(frontNear(queueFronts(g), hx + 0.4, hy, BUSINESS.queueLine.headSnapM)).toBe(frontAt(g, 5, 6));
  });

  it('stays within secure ground rules: a security lane front heads a line', () => {
    const g = grid(20, 20);
    paint(g, 11, 0, 20, 20, ZONE.Secure);
    put(g, 'security', 10, 10, 1);
    expect(queueFronts(g).length).toBeGreaterThan(0);
  });
});

/** A sim with a test terminal and the first line that fits straight back from a desk front. */
function simWithLine(): { sim: Sim; pts: number[] } {
  const sim = ownedSim();
  buildTestAirport(sim, { ground: false });
  expect(buildTestTerminal(sim, { atc: false })).toEqual([]);
  const g = sim.business.grids[0]!;
  for (const f of queueFronts(g)) {
    const [x, y] = frontCentreM(f);
    const pts = [x, y, x + f.dx * 4, y + f.dy * 4];
    if (planQueueLine(g, pts).problem === null) return { sim, pts };
  }
  throw new Error('no desk front with room for a line');
}

describe('queue line commands (PX5)', () => {
  it('is deterministic with a line and passengers', () => {
    const go = (): number => {
      const { sim, pts } = simWithLine();
      run(sim, { type: 'placeQueueLine', building: sim.business.grids[0]!.id, pts });
      sim.enqueue({ type: 'setTestTraffic', perHour: 60, turnScale: 0.1 });
      for (let t = 0; t < 2000; t++) sim.step();
      return sim.stateHash();
    };
    expect(go()).toBe(go());
  });

  it('refuses the old Queue belts prop', () => {
    const { sim } = simWithLine();
    expect(run(sim, { type: 'placeProp', building: sim.business.grids[0]!.id, asset: PROFILES.walkSample.beltAsset, x: 100, y: 100, rot: 0 })).toEqual(['queueBeltsDrawn']);
  });

  it('places and removes a line with its price and undo', () => {
    const { sim, pts } = simWithLine();
    const g = sim.business.grids[0]!;
    const id = g.id;
    const cash = sim.cash;
    expect(run(sim, { type: 'placeQueueLine', building: id, pts })).toEqual([]);
    expect(g.queueLines.length).toBe(1);
    expect(sim.cash).toBe(cash - lineCost(pts));
    expect(run(sim, { type: 'placeQueueLine', building: id, pts })).toEqual(['queueLineBankTaken']);
    run(sim, { type: 'undo' });
    expect(sim.business.grids[0]!.queueLines.length).toBe(0);
    expect(sim.cash).toBe(cash);
    run(sim, { type: 'redo' });
    expect(sim.business.grids[0]!.queueLines.length).toBe(1);
    expect(run(sim, { type: 'removeQueueLine', building: id, x: pts[2]!, y: pts[3]! })).toEqual([]);
    expect(sim.business.grids[0]!.queueLines.length).toBe(0);
    expect(sim.cash).toBe(cash);
    expect(run(sim, { type: 'removeQueueLine', building: id, x: pts[2]!, y: pts[3]! })).toEqual(['nothingThere']);
  });

  it('saves and restores lines with the same hash', () => {
    const { sim, pts } = simWithLine();
    run(sim, { type: 'placeQueueLine', building: sim.business.grids[0]!.id, pts });
    for (let i = 0; i < 200; i++) sim.step();
    const c = new Sim(sim.seed, sim.options);
    c.restore(JSON.parse(JSON.stringify(sim.serialize())));
    expect(c.business.grids[0]!.queueLines).toEqual(sim.business.grids[0]!.queueLines);
    expect(c.stateHash()).toBe(sim.stateHash());
  });

  it('turns Queue belts props of a version 45 save into lines headed at the desk front', () => {
    const { sim, pts } = simWithLine();
    const g = sim.business.grids[0]!;
    const f = queueFronts(g)[frontNear(queueFronts(g), pts[0]!, pts[1]!)]!;
    // A belt rot 0 whose upper lane starts beside the front cell, as PX4 placed them.
    const asset = PROFILES.walkSample.beltAsset;
    const data = JSON.parse(JSON.stringify(sim.serialize())) as { version: number; business: { grids: { props: unknown[]; queueLines?: unknown }[] } };
    data.version = 45;
    delete data.business.grids[0]!.queueLines;
    data.business.grids[0]!.props.push({ asset, x: (f.x + f.dx) * 2, y: (f.y + f.dy) * 2, rot: 0 });
    data.business.grids[0]!.props.push({ asset, x: 1000, y: 1000, rot: 0 });
    const c = new Sim(sim.seed, sim.options);
    c.restore(data as never);
    const lines = c.business.grids[0]!.queueLines;
    expect(c.business.grids[0]!.props.some((p) => p.asset === asset)).toBe(false);
    expect(lines.length).toBe(1);
    expect(lines[0]!.pts.slice(0, 2)).toEqual(frontCentreM(f));
    for (const v of lines[0]!.pts) expect(v * 2).toBe(Math.round(v * 2));
  });
});

describe('queue line arc helpers (PX9)', () => {
  /** Head at (2, 2), east 4 m, south 3 m. */
  const pts = [2, 2, 6, 2, 6, 5];
  const out = new Float64Array(4);

  it('finds the point at an arc and the way to the head, clamped to the line', () => {
    expect(lineLength(pts)).toBe(7);
    linePoint(pts, 0, out);
    expect([out[0], out[1], out[2], out[3]]).toEqual([2, 2, -1, 0]);
    linePoint(pts, 4, out);
    expect([out[0], out[1]]).toEqual([6, 2]);
    linePoint(pts, 5.5, out);
    expect([out[0], out[1], out[2], out[3]]).toEqual([6, 3.5, 0, -1]);
    linePoint(pts, 99, out);
    expect([out[0], out[1]]).toEqual([6, 5]);
    linePoint(pts, -3, out);
    expect([out[0], out[1]]).toEqual([2, 2]);
  });

  it('projects a point to the arc of the nearest point, the first segment winning ties', () => {
    expect(lineProject(pts, 4, 1)).toBe(2);
    expect(lineProject(pts, 7, 4)).toBe(6);
    expect(lineProject(pts, 0, 0)).toBe(0);
    // Equally near both segments of the corner: the first one wins.
    expect(lineProject(pts, 7, 1)).toBe(4);
    expect(lineProject(pts, 6, 9)).toBe(7);
  });

  it('puts the mouth a quarter meter back from the end along the last segment', () => {
    const m = new Float64Array(2);
    lineMouth(pts, 0.25, m);
    expect([m[0], m[1]]).toEqual([6, 4.75]);
    lineMouth([0, 0, 0.1, 0], 0.25, m);
    expect([m[0], m[1]]).toEqual([0, 0]);
  });
});

describe('walk to a drawn line (PX9)', () => {
  it('builds the drawn line index and spot count on the lead node', () => {
    const { sim, pts } = simWithLine();
    const g = sim.business.grids[0]!;
    run(sim, { type: 'placeQueueLine', building: g.id, pts });
    const t = sim.business.serviceTable(g.id)!;
    const leads: number[] = [];
    for (let k = 0; k < t.count; k++) if (t.qLineIdx[k]! >= 0) leads.push(k);
    expect(leads.length).toBe(1);
    const k = leads[0]!;
    expect(t.qLineIdx[k]).toBe(0);
    expect(t.qLineDrawn[k]).toBe(1);
    expect(t.qDrawn[k]).toBe(Math.floor(lineLength(pts) / BUSINESS.queueLine.slotM + 1e-9) + 1);
    for (let j = 0; j < t.count; j++) if (j !== k) expect(t.qLineIdx[j]).toBe(-1);
  });

  it('sends a group on the drawn part to the mouth cell and keeps the spot past the drawn end', () => {
    const { sim, pts } = simWithLine();
    const g = sim.business.grids[0]!;
    run(sim, { type: 'placeQueueLine', building: g.id, pts });
    const t = sim.business.serviceTable(g.id)!;
    const lead = t.qLineIdx.findIndex((v) => v >= 0);
    const out = new Int32Array(2);
    const mouth = new Float64Array(2);
    lineMouth(pts, MOUTH_BACK_M, mouth);
    for (const rank of [0, t.qDrawn[lead]! - 1]) {
      expect(drawnMouthCell(t, lead, rank, g, out)).toBe(true);
      expect([out[0], out[1]]).toEqual([Math.floor(mouth[0]! / TERMINAL_CELL_M), Math.floor(mouth[1]! / TERMINAL_CELL_M)]);
    }
    out.fill(-7);
    expect(drawnMouthCell(t, lead, t.qDrawn[lead]!, g, out)).toBe(false);
    expect([out[0], out[1]]).toEqual([-7, -7]);
    const other = t.qLineIdx.findIndex((v) => v < 0);
    expect(drawnMouthCell(t, other, 0, g, out)).toBe(false);
  });

  it('lets passengers attach to the line in a running terminal', () => {
    const sim = ownedSim();
    buildTestAirport(sim);
    expect(buildTestTerminal(sim, { checkIn: 4, security: 2, gateDesk: 2 })).toEqual([]);
    const g = sim.business.grids[0]!;
    let pts: number[] | null = null;
    for (const f of queueFronts(g)) {
      const [x, y] = frontCentreM(f);
      const cand = [x, y, x + f.dx * 4, y + f.dy * 4];
      if (planQueueLine(g, cand).problem === null) {
        pts = cand;
        break;
      }
    }
    expect(pts).not.toBeNull();
    run(sim, { type: 'placeQueueLine', building: g.id, pts: pts! });
    const wide = AIRCRAFT.findIndex((a) => a.id === 'a320neo');
    for (const offset of [0, 0, 400, 400]) expect(sim.traffic.scheduleArrival(wide, sim.traffic.nowTick + 100 + offset, 0, 6000, -1)).toBeGreaterThanOrEqual(0);
    const s = sim.journeys.passengers;
    let attached = 0;
    for (let t = 0; t < 12000; t++) {
      sim.step();
      for (let q = 0; q < s.hi; q++) {
        if (s.mode[q] === PAX_MODE.Free || s.qline[q]! < 0) continue;
        attached++;
        expect(s.shown[q]).toBe(1);
      }
    }
    expect(attached).toBeGreaterThan(0);
  }, 120000);

  it('forgets the lane of a passenger that is placed again or whose grid is removed', () => {
    const sim = ownedSim();
    buildTestAirport(sim);
    expect(buildTestTerminal(sim, { checkIn: 4, security: 2, gateDesk: 2 })).toEqual([]);
    const s = sim.journeys.passengers;
    const q = 0;
    s.claim(q);
    s.pgrid[q] = 0;
    s.shown[q] = 1;
    s.qline[q] = 0;
    s.qs[q] = 3;
    const place = (sim.journeys as unknown as { setGoal(q: number, g: number, x: number, y: number, h: number, mode: number, seat: number): void }).setGoal.bind(sim.journeys);
    // Placed on the grid it already stands on: the lane is kept.
    place(q, 0, 4, 4, 0, PAX_MODE.Queued, -1);
    expect(s.qline[q]).toBe(0);
    // Placed on another grid: the lane belongs to the old one.
    place(q, 1, 4, 4, 0, PAX_MODE.Queued, -1);
    expect(s.qline[q]).toBe(-1);
    s.qline[q] = 0;
    s.shown[q] = 0;
    place(q, 1, 4, 4, 0, PAX_MODE.Queued, -1);
    expect(s.qline[q]).toBe(-1);
    s.pgrid[q] = 1;
    s.qline[q] = 2;
    sim.journeys.onGridRemoved(1);
    expect(s.pgrid[q]).toBe(-1);
    expect(s.qline[q]).toBe(-1);
  });
});
