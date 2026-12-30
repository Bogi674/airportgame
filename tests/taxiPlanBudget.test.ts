import { describe, expect, it } from 'vitest';
import type { AirfieldPayload } from '@shared/airfield';
import { buildPlan } from '@render/markings/taxiPlan';
import { CI_TIME_SLACK, ownedSim, run } from './helpers';

type Command = Parameters<typeof run>[1];

const PARALLEL_Y = 5190;
const CONNECTORS = 8;
const SPURS = 8;

/** A large airfield: one runway, a parallel taxiway, connectors up to the runway, spurs down to two aprons. Sectioning makes about 31 taxiway records. */
function largeAirfield(): AirfieldPayload {
  const sim = ownedSim();
  const errors: string[] = [];
  const go = (c: Command): void => {
    errors.push(...run(sim, c));
  };
  go({ type: 'buildRunway', x: 2000, y: 5000, headingDeg: 90, lengthM: 3600, code: 'C', approach: 'precision', surface: 'asphalt', tier: 2 });
  go({ type: 'buildTaxiway', points: [{ x: 2000, y: PARALLEL_Y }, { x: 5600, y: PARALLEL_Y }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
  for (let i = 0; i < CONNECTORS; i++) {
    const x = 2200 + i * 400;
    go({ type: 'buildTaxiway', points: [{ x, y: PARALLEL_Y }, { x: x + 20, y: 5110 }, { x: x + 80, y: 5026 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
  }
  go({ type: 'buildApron', polygon: [{ x: 2400, y: 5300 }, { x: 3400, y: 5300 }, { x: 3400, y: 5400 }, { x: 2400, y: 5400 }], surface: 'concrete', tier: 2 });
  go({ type: 'buildApron', polygon: [{ x: 4000, y: 5300 }, { x: 5000, y: 5300 }, { x: 5000, y: 5400 }, { x: 4000, y: 5400 }], surface: 'concrete', tier: 2 });
  for (let i = 0; i < SPURS; i++) {
    const x = 2450 + i * 330;
    go({ type: 'buildTaxiway', points: [{ x, y: PARALLEL_Y }, { x, y: 5310 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
  }
  if (errors.length > 0) throw new Error(`large airfield failed: ${errors.join(', ')}`);
  return sim.airfield.data;
}

describe('taxi plan on a large airfield', () => {
  it('rebuilds within the rebake budget once warm (R6-12)', { retry: 2 }, () => {
    const af = largeAirfield();
    // The first build pays for JIT warm up once per session; the budget is for the rebakes after it.
    buildPlan(af);
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      buildPlan(af);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[1]).toBeLessThan(100 * CI_TIME_SLACK);
  });
});
