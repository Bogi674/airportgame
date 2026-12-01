import { describe, expect, it } from 'vitest';
import { BUSINESS, PROFILES } from '@data/index';
import { ZONE, type TerminalGrid } from '@shared/business';
import { Sim } from '@sim/sim';
import { frontCentreM, frontNear, lineAt, lineCost, lineLength, lineSpots, planQueueLine, queueBank, queueFronts } from '@shared/queueLines';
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
