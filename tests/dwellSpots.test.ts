import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '@data/aircraft';
import { FIXTURE_KEYS } from '@shared/business';
import { PAX_MODE } from '@sim/cohorts/passengers';
import { cellOf } from '@sim/cohorts/paxMotion';
import { buildNavGrid, navStandAt } from '@sim/terminal/navGrid';
import type { Sim } from '@sim/sim';
import { buildTestAirport, buildTestTerminal, ownedSim } from './helpers';

const WIDE = AIRCRAFT.findIndex((a) => a.id === 'a320neo');
const SECURITY = FIXTURE_KEYS.indexOf('security') + 1;
const SAMPLE_EVERY = 100;
const TICKS = 3000;
const MIN_APART_M = 0.6;
/** A dweller this close to its goal has arrived; one further off is still walking to it. */
const ARRIVED_M = 0.05;

/** A busy terminal with a seat row and three security lanes, and departing groups that walk, queue and dwell. */
function busySecuritySim(seed = 'DWELL-0001'): Sim {
  const sim = ownedSim(seed);
  buildTestAirport(sim);
  expect(buildTestTerminal(sim, { checkIn: 2, security: 3, gateDesk: 2, seating: 6 })).toEqual([]);
  expect(sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 100, 0, 6000, -1)).toBeGreaterThanOrEqual(0);
  return sim;
}

describe('dwell and queue spots at a busy terminal (T67, T54)', () => {
  it('keeps standing dwellers off fixture cells and apart from other groups', () => {
    const sim = busySecuritySim();
    const s = sim.cohorts.passengers;
    let dwellers = 0;
    for (let t = 0; t < TICKS; t++) {
      sim.step();
      if (t % SAMPLE_EVERY !== SAMPLE_EVERY - 1) continue;
      const standing: { q: number; g: number; group: number }[] = [];
      for (let q = 0; q < s.hi; q++) {
        if (s.mode[q] !== PAX_MODE.Dwelling || s.shown[q] !== 1 || s.pgrid[q] < 0) continue;
        const g = s.pgrid[q]!;
        const grid = sim.business.grids[g]!;
        const c = cellOf(grid, s.x[q]!, s.y[q]!);
        if (c < 0) continue;
        dwellers++;
        if (Math.hypot(s.gx[q]! - s.x[q]!, s.gy[q]! - s.y[q]!) > ARRIVED_M) continue;
        const at = `passenger ${q} at tick ${sim.tick} cell ${c} fixture ${grid.fixture[c]} floor ${grid.floor[c]}`;
        expect(grid.floor[c]!, at).toBeGreaterThan(0);
        expect(navStandAt(buildNavGrid(grid), s.gx[q]!, s.gy[q]!), at).toBe(true);
        for (const o of standing) {
          if (o.g !== g || o.group === s.group[q]) continue;
          const d = Math.hypot(s.x[o.q]! - s.x[q]!, s.y[o.q]! - s.y[q]!);
          expect(d, `${at} is ${d} m from passenger ${o.q} of another group`).toBeGreaterThanOrEqual(MIN_APART_M);
        }
        standing.push({ q, g, group: s.group[q]! });
      }
    }
    expect(dwellers).toBeGreaterThan(0);
  }, 120000);

  it('keeps every security queue slot on open floor', () => {
    const sim = busySecuritySim();
    let slots = 0;
    const check = (): void => {
      for (let g = 0; g < sim.business.grids.length; g++) {
        const grid = sim.business.grids[g]!;
        const wg = sim.business.walkGraphs[g]!;
        const nodes = sim.business.serviceNodes[g]!;
        for (let n = 0; n < nodes.count; n++) {
          if (nodes.kind[n] !== SECURITY) continue;
          for (let i = 0; i < nodes.qLineLen[n]!; i++) {
            const at = n * nodes.slots + i;
            const x = nodes.qLineX[at]! - grid.x0;
            const y = nodes.qLineY[at]! - grid.y0;
            const c = y * grid.w + x;
            const where = `security node ${n} slot ${i} cell ${c} at (${nodes.qLineX[at]}, ${nodes.qLineY[at]}) fixture ${grid.fixture[c]} floor ${grid.floor[c]} blocked ${wg.blocked[c]}`;
            expect(x >= 0 && y >= 0 && x < grid.w && y < grid.h, where).toBe(true);
            expect(grid.fixture[c], where).toBe(0);
            expect(grid.floor[c]!, where).toBeGreaterThan(0);
            expect(wg.blocked[c], where).toBe(0);
            slots++;
          }
        }
      }
    };
    check();
    for (let t = 0; t < TICKS; t++) {
      sim.step();
      if (t % SAMPLE_EVERY === SAMPLE_EVERY - 1) check();
    }
    expect(slots).toBeGreaterThan(0);
  }, 120000);

  it('is deterministic over 2000 ticks from one seed', () => {
    const a = busySecuritySim('DWELL-0002');
    const b = busySecuritySim('DWELL-0002');
    for (let t = 0; t < 2000; t++) {
      a.step();
      b.step();
    }
    expect(b.stateHash()).toBe(a.stateHash());
  }, 120000);
});
