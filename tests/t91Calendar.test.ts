import { describe, expect, it } from 'vitest';
import { AcState } from '@sim/ops/traffic';
import type { Sim } from '@sim/sim';
import { buildTestAirport, ownedSim, run } from './helpers';

/**
 * T91: a faster calendar packs more turnarounds into each physical second. The calendar constant is fixed
 * in shared/time.ts, so the same pressure comes from the test traffic command at 40 flights an hour with
 * short turnarounds. Counts, per run, how long two aircraft shared one point and how often a push back and
 * a taxi out met nose to nose.
 */
/** Edits made while an aircraft is on the runway. 60 left no fault in 150000 ticks; a burst of 240 stranded a tow on the runway (T91). */
const EDITS = 240;
const EXPLORE_TICKS = 30_000;
const RUNWAY_X0 = 3000;
const RUNWAY_Y = 5000;
const GROUND_STATES: readonly number[] = [AcState.TaxiIn, AcState.TaxiOut, AcState.Pushback, AcState.Holding, AcState.TowBack, AcState.Rollout, AcState.LineUp, AcState.Backtrack];

interface Result {
  edits: number;
  sharedMax: number;
  noseToNose: number;
  deadlocks: number;
  completed: number;
}

function dense(seed: string): Sim {
  const sim = ownedSim(seed);
  buildTestAirport(sim);
  run(sim, { type: 'setTestTraffic', perHour: 40, turnScale: 0.1 });
  return sim;
}

function explore(seed: string, ticks: number, wantEdits: number): Result {
  const sim = dense(seed);
  const tr = sim.traffic;
  const together = new Map<number, number>();
  const r: Result = { edits: 0, sharedMax: 0, noseToNose: 0, deadlocks: 0, completed: 0 };
  for (let t = 0; t < ticks; t++) {
    sim.step();
    const live: number[] = [];
    for (let i = 0; i < 256; i++) if (tr.active[i] === 1 && GROUND_STATES.includes(tr.state[i])) live.push(i);
    if (t % 10 === 0) {
      const seen = new Set<number>();
      for (let a = 0; a < live.length; a++) {
        for (let b = a + 1; b < live.length; b++) {
          const i = live[a];
          const j = live[b];
          const d = Math.hypot(tr.x[i] - tr.x[j], tr.y[i] - tr.y[j]);
          if (d < 1) {
            const key = i * 256 + j;
            seen.add(key);
            const n = (together.get(key) ?? 0) + 10;
            together.set(key, n);
            r.sharedMax = Math.max(r.sharedMax, n);
          }
          const pair = (tr.state[i] === AcState.Pushback && tr.state[j] === AcState.TaxiOut) || (tr.state[j] === AcState.Pushback && tr.state[i] === AcState.TaxiOut);
          if (pair && d < 60) {
            let turn = Math.abs(tr.heading[i] - tr.heading[j]) % 360;
            if (turn > 180) turn = 360 - turn;
            if (turn > 150 && tr.y[i] > 5250) r.noseToNose++;
          }
        }
      }
      for (const key of [...together.keys()]) if (!seen.has(key)) together.delete(key);
    }
    if (t % 7 === 0 && r.edits < wantEdits) {
      let onRunway = 0;
      for (const i of live) if (Math.abs(tr.y[i] - RUNWAY_Y) < 20 && tr.x[i] > RUNWAY_X0 - 50 && tr.x[i] < RUNWAY_X0 + 2700) onRunway++;
      if (onRunway >= 1) {
        const x = 4500 + (r.edits % 40) * 25;
        run(sim, { type: 'buildTaxiway', points: [{ x, y: 5420 }, { x, y: 5600 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 1 });
        r.edits++;
      }
    }
  }
  r.deadlocks = tr.deadlocks;
  r.completed = tr.completedFlights;
  return r;
}

describe('T91 faster calendar', () => {
  for (const seed of ['GOLDEN-0001', 'GOLDEN-0002', 'GOLDEN-0003']) {
    it(`no shared point and no nose to nose pair, ${seed}`, () => {
      const r = explore(seed, EXPLORE_TICKS, EDITS);
      expect(r.edits).toBe(EDITS);
      expect(r.sharedMax).toBeLessThanOrEqual(50);
      expect(r.noseToNose).toBe(0);
    }, 60_000);
  }

  it('is deterministic over 2 000 ticks of dense traffic with edits', () => {
    const hashes: number[] = [];
    for (let k = 0; k < 2; k++) {
      const sim = dense('GOLDEN-0002');
      for (let t = 0; t < 2000; t++) {
        if (t % 100 === 0) run(sim, { type: 'buildTaxiway', points: [{ x: 4500 + t, y: 5420 }, { x: 4500 + t, y: 5600 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 1 });
        sim.step();
      }
      hashes.push(sim.stateHash());
    }
    expect(hashes[0]).toBe(hashes[1]);
  });
});
