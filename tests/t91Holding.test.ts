import { describe, expect, it } from 'vitest';
import { AcState } from '@sim/ops/traffic';
import type { Sim } from '@sim/sim';
import { buildTestAirport, ownedSim, run } from './helpers';

/**
 * T91: a Rollout at its exit waits on a Holding departure's claim while that departure waits on the runway
 * slot the Rollout refreshes. The cycle was hidden because the slot wait named nobody. After a burst of edits
 * on dense traffic no Rollout may stand still for long.
 */
const EDITS = 240;
const TICKS = 60_000;
const MAX_STOPPED_TICKS = 3000;
const RUNWAY_X0 = 3000;
const RUNWAY_Y = 5000;
const GROUND_STATES: readonly number[] = [AcState.TaxiIn, AcState.TaxiOut, AcState.Pushback, AcState.Holding, AcState.TowBack, AcState.Rollout, AcState.LineUp, AcState.Backtrack];

function dense(seed: string): Sim {
  const sim = ownedSim(seed);
  buildTestAirport(sim);
  run(sim, { type: 'setTestTraffic', perHour: 40, turnScale: 0.1 });
  return sim;
}

describe('T91 rollout behind a holding departure', () => {
  it('no Rollout stays stopped for 3000 ticks after a burst of edits', () => {
    const sim = dense('GOLDEN-0002');
    const tr = sim.traffic;
    const stoppedSince = new Map<number, { x: number; y: number; tick: number }>();
    let edits = 0;
    let worst = 0;
    let lapsed = 0;
    const exitSeen = new Map<number, number>();
    const replanned = new Set<number>();
    for (let t = 0; t < TICKS; t++) {
      sim.step();
      if (t % 7 === 0 && edits < EDITS) {
        let onRunway = 0;
        for (let i = 0; i < 256; i++) {
          if (tr.active[i] === 1 && GROUND_STATES.includes(tr.state[i]) && Math.abs(tr.y[i] - RUNWAY_Y) < 20 && tr.x[i] > RUNWAY_X0 - 50 && tr.x[i] < RUNWAY_X0 + 2700) onRunway++;
        }
        if (onRunway >= 1) {
          const x = 4500 + (edits % 40) * 25;
          run(sim, { type: 'buildTaxiway', points: [{ x, y: 5420 }, { x, y: 5600 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 1 });
          edits++;
        }
      }
      if (t % 100 !== 0) continue;
      // Read again each sample: an airfield edit allocates new reservation arrays.
      const rsvEnd = (tr as unknown as { rsvEnd: Int32Array }).rsvEnd;
      for (let i = 0; i < 256; i++) {
        if (tr.active[i] !== 1 || tr.state[i] !== AcState.Rollout) {
          exitSeen.delete(i);
          continue;
        }
        // A rolling arrival re-planned to a farther exit (a jump of over 30 m, not the small shift of a network rebuild) keeps a live runway slot until it vacates.
        const was = exitSeen.get(i);
        if (was !== undefined && tr.rwyExitS[i] - was > 30) replanned.add(i);
        exitSeen.set(i, tr.rwyExitS[i]);
        // An airfield edit wipes every reservation (an older fault, end 0), so only a stale non zero end counts.
        if (replanned.has(i) && rsvEnd[tr.rwySlot[i]] !== 0 && rsvEnd[tr.rwySlot[i]] < sim.tick) lapsed++;
      }
      for (const i of [...replanned]) if (tr.state[i] !== AcState.Rollout) replanned.delete(i);
      for (let i = 0; i < 256; i++) {
        if (tr.active[i] !== 1 || tr.state[i] !== AcState.Rollout || tr.speed[i] > 0) {
          stoppedSince.delete(i);
          continue;
        }
        const was = stoppedSince.get(i);
        if (was && was.x === tr.x[i] && was.y === tr.y[i]) worst = Math.max(worst, t - was.tick);
        else stoppedSince.set(i, { x: tr.x[i], y: tr.y[i], tick: t });
      }
    }
    expect(edits).toBe(EDITS);
    expect(lapsed).toBe(0);
    expect(worst).toBeLessThanOrEqual(MAX_STOPPED_TICKS);
  }, 120_000);
});
