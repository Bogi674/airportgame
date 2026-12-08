import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '@data/aircraft';
import { AIRFIELD } from '@data/index';
import { AcState } from '@sim/ops/traffic';
import { buildTestAirport, ownedSim, run } from './helpers';

/** TIME1 (handoff/BACKLOG.md): a runway in use flip while aircraft taxi out must not squeeze two aircraft below the code clearance. */
const SLACK_M = 0.5;
const CODE_CLEARANCE_M = AIRFIELD.codes.C.taxiSepM - AIRFIELD.codes.C.spanM;

/** Gap between two oriented boxes (length along the heading, span across) by the largest separating axis distance; negative when they overlap. */
function boxGap(ax: number, ay: number, ah: number, al: number, aw: number, bx: number, by: number, bh: number, bl: number, bw: number): number {
  const axes = [ah, ah + Math.PI / 2, bh, bh + Math.PI / 2];
  const radius = (h: number, l: number, w: number, axis: number): number =>
    0.5 * (l * Math.abs(Math.cos(h - axis)) + w * Math.abs(Math.sin(h - axis)));
  let gap = -Infinity;
  for (const axis of axes) {
    const centres = Math.abs((bx - ax) * Math.cos(axis) + (by - ay) * Math.sin(axis));
    gap = Math.max(gap, centres - radius(ah, al, aw, axis) - radius(bh, bl, bw, axis));
  }
  return gap;
}

interface Setup {
  perHour: number;
  flipEvery: number;
  flips: number;
}

/** Worst wingtip shortfall in metres below the code clearance over a run with forced wind flips. */
function worstShortfall(s: Setup): number {
  const sim = ownedSim('GOLDEN-0002');
  buildTestAirport(sim);
  run(sim, { type: 'setTestTraffic', perHour: s.perHour, turnScale: 0.1 });
  const tr = sim.traffic;
  tr.windKt = 15;
  tr.windFromDeg = 90;
  let worst = 0;
  const total = s.flipEvery * (s.flips + 1);
  for (let t = 1; t <= total; t++) {
    if (t % s.flipEvery === 0) tr.windFromDeg = (tr.windFromDeg + 180) % 360;
    sim.step();
    if (t % 5 !== 0) continue;
    for (let i = 0; i < 256; i++) {
      if (tr.active[i] === 0 || (tr.state[i] !== AcState.TaxiIn && tr.state[i] !== AcState.TaxiOut)) continue;
      const di = AIRCRAFT[tr.type[i]].dimensions;
      for (let j = i + 1; j < 256; j++) {
        if (tr.active[j] === 0 || (tr.state[j] !== AcState.TaxiIn && tr.state[j] !== AcState.TaxiOut)) continue;
        const dj = AIRCRAFT[tr.type[j]].dimensions;
        const gap = boxGap(tr.x[i], tr.y[i], tr.heading[i], di.lengthM, di.wingspanM, tr.x[j], tr.y[j], tr.heading[j], dj.lengthM, dj.wingspanM);
        worst = Math.max(worst, CODE_CLEARANCE_M - gap);
      }
    }
  }
  expect(tr.completedFlights).toBeGreaterThan(0);
  return worst;
}

describe('runway in use flip keeps wingtip clearance (TIME1)', () => {
  const setups: Setup[] = [
    { perHour: 20, flipEvery: 9000, flips: 2 },
    { perHour: 40, flipEvery: 6000, flips: 3 },
    { perHour: 40, flipEvery: 15000, flips: 2 },
  ];
  setups.forEach((s) => {
    it(`${s.perHour} flights per hour, flip every ${s.flipEvery} ticks`, () => {
      expect(worstShortfall(s)).toBeLessThanOrEqual(SLACK_M);
    }, 60_000);
  });
});
