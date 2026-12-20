import { describe, expect, it } from 'vitest';
import { AcState } from '@sim/ops/traffic';
import type { Sim } from '@sim/sim';
import { buildTestAirport, ownedSim, run } from './helpers';

/** BUG2: an airfield edit keeps the runway reservations of surviving runways, so a landing keeps its protection. */
const SLOTS_PER_RUNWAY = 8;
const MAX_TICKS = 30_000;

function dense(seed: string): Sim {
  const sim = ownedSim(seed);
  buildTestAirport(sim);
  run(sim, { type: 'setTestTraffic', perHour: 40, turnScale: 0.1 });
  return sim;
}

function edit(sim: Sim, n: number): void {
  const x = 4500 + n * 25;
  run(sim, { type: 'buildTaxiway', points: [{ x, y: 5420 }, { x, y: 5600 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 1 });
}

function rsvEndOf(sim: Sim): Int32Array {
  return (sim.traffic as unknown as { rsvEnd: Int32Array }).rsvEnd;
}

describe('runway slots survive an airfield edit', () => {
  it('a rolling aircraft keeps a live slot on its runway after an edit', () => {
    const sim = dense('GOLDEN-0002');
    const tr = sim.traffic;
    let found = -1;
    for (let t = 0; t < MAX_TICKS && found < 0; t++) {
      sim.step();
      for (let i = 0; i < 256; i++) {
        if (tr.active[i] === 1 && tr.state[i] === AcState.Rollout && tr.rwySlot[i] >= 0) {
          found = i;
          break;
        }
      }
    }
    expect(found).toBeGreaterThanOrEqual(0);
    const runwayId = sim.airfield.data.runways[tr.rwyIdx[found]].id;
    const endBefore = rsvEndOf(sim)[tr.rwySlot[found]];
    expect(endBefore).toBeGreaterThanOrEqual(sim.tick);
    edit(sim, 0);
    sim.step();
    expect(tr.active[found]).toBe(1);
    const slot = tr.rwySlot[found];
    expect(slot).toBeGreaterThanOrEqual(0);
    expect(sim.airfield.data.runways[Math.floor(slot / SLOTS_PER_RUNWAY)].id).toBe(runwayId);
    expect(sim.airfield.data.runways[tr.rwyIdx[found]].id).toBe(runwayId);
    expect(rsvEndOf(sim)[slot]).toBeGreaterThanOrEqual(sim.tick);
  }, 120_000);

  it('a rolling aircraft is lost, with no stale slot, when its runway is demolished', () => {
    const sim = dense('GOLDEN-0002');
    const tr = sim.traffic;
    let found = -1;
    for (let t = 0; t < MAX_TICKS && found < 0; t++) {
      sim.step();
      for (let i = 0; i < 256; i++) {
        if (tr.active[i] === 1 && tr.state[i] === AcState.Rollout && tr.rwySlot[i] >= 0) {
          found = i;
          break;
        }
      }
    }
    expect(found).toBeGreaterThanOrEqual(0);
    run(sim, { type: 'buildRunway', x: 3000, y: 3600, headingDeg: 90, lengthM: 2600, code: 'C', approach: 'precision', surface: 'asphalt', tier: 2 });
    sim.step();
    expect(sim.airfield.data.runways.length).toBe(2);
    const keptRow = sim.airfield.data.runways.findIndex((r) => r.id === 1);
    expect(Math.floor(tr.rwySlot[found] / SLOTS_PER_RUNWAY)).toBe(keptRow);
    expect(tr.rwyIdx[found]).toBe(keptRow);
    run(sim, { type: 'demolish', kind: 'runway', id: 1 });
    sim.step();
    expect(sim.airfield.data.runways.length).toBe(1);
    expect(tr.active[found] === 1 && tr.rwyIdx[found] === 0 && tr.rwySlot[found] >= 0).toBe(false);
  }, 120_000);

  it('2000 ticks with three edits give one hash from one seed', () => {
    const hashOf = (): ReturnType<Sim['stateHash']> => {
      const sim = dense('GOLDEN-0003');
      for (let t = 0; t < 2000; t++) {
        sim.step();
        if (t === 500 || t === 1000 || t === 1500) edit(sim, t / 500);
      }
      return sim.stateHash();
    };
    expect(hashOf()).toBe(hashOf());
  }, 120_000);
});
