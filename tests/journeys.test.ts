import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '@data/aircraft';
import { BUSINESS, PROFILES } from '@data/index';
import { Sim } from '@sim/sim';
import { packTyped } from '@sim/save/pack';
import { Stage, type Journeys } from '@sim/passengers/journeys';
import { PAX_MODE } from '@sim/passengers/passengers';
import { memberSeedOf } from '@sim/passengers/traits';
import type { ServiceNodes } from '@sim/terminal/serviceNodes';
import { FlState } from '@sim/ops/traffic';
import { FIXTURE_KEYS, LEDGER_CATEGORIES, TERMINAL_CELL_M, TICKS_PER_MINUTE } from '@shared/business';
import { gameSecondsToTicks } from '@shared/time';
import { PEOPLE_MODE, SnapHeader, SNAPSHOT_PEOPLE_CAPACITY, STAFF_ID_BASE, createSnapshotBuffer, createSnapshotViews, type SnapshotViews } from '@shared/snapshot';
import { cornerWorld } from '@shared/terminalOps';
import { seatSpots } from '@shared/props';
import { PROFILE_KEYS } from '@data/schemas/profiles';
import { nearestNode, walkDistance } from '@sim/terminal/walkDistance';
import { cellAt } from '@sim/passengers/walkSample';
import { asPre54, buildTestAirport, buildTestTerminal, OPTIONS, ownedSim, run, type TerminalOptions } from './helpers';

const WIDE = AIRCRAFT.findIndex((a) => a.id === 'a320neo');

/** A sim with an airport and a terminal that has a curb, check in, security and gate desks. */
function terminalSim(seed?: string, o: TerminalOptions = { checkIn: 4, security: 2, gateDesk: 2 }): Sim {
  const sim = ownedSim(seed);
  buildTestAirport(sim);
  expect(buildTestTerminal(sim, o)).toEqual([]);
  return sim;
}

function scheduleWide(sim: Sim): number {
  const f = sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 100, 0, 600, -1);
  expect(f).toBeGreaterThanOrEqual(0);
  return f;
}

/** Slots on the free list, in order. Fails when the chain loops or runs past hi. */
function freeSlots(co: Journeys): number[] {
  const out: number[] = [];
  let c = co.freeHead;
  while (c >= 0) {
    expect(out.length).toBeLessThan(co.hi);
    expect(out).not.toContain(c);
    out.push(c);
    c = co.next[c];
  }
  return out;
}

describe('journey store', () => {
  it('alloc and free reuse slots and keep hi', () => {
    const co = ownedSim().journeys;
    const a = co.alloc();
    const b = co.alloc();
    expect([a, b]).toEqual([0, 1]);
    expect(co.hi).toBe(2);
    co.free(a);
    expect(co.alloc()).toBe(a);
    expect(co.hi).toBe(2);
    expect(co.alloc()).toBe(2);
    expect(co.hi).toBe(3);
    expect(co.stage[b]).toBe(Stage.Free);
  });

  it('a wide flight at an eligible terminal generates journeys that sum to its passengers', () => {
    const sim = terminalSim();
    const f = scheduleWide(sim);
    const co = sim.journeys;
    const pax = sim.business.paxFor(f);
    expect(sim.business.paxGrid(f)).toBeGreaterThanOrEqual(0);
    expect(pax).toBeGreaterThan(0);
    let sum = 0;
    let live = 0;
    for (let c = 0; c < co.hi; c++) {
      if (co.stage[c] === Stage.Free || co.flight[c] !== f) continue;
      sum += 1;
      live++;
    }
    expect(live).toBeGreaterThan(0);
    expect(sum).toBe(pax);
    expect(co.generated).toBe(pax);
    expect(co.generated).toBe(co.active);
    expect(co.flActive[f]).toBe(pax);
  });

  it('each passenger is its own journey', () => {
    const sim = terminalSim();
    const f = scheduleWide(sim);
    const co = sim.journeys;
    const n = sim.business.paxFor(f);
    expect(n).toBeGreaterThanOrEqual(50);
    const profiles = new Set<number>();
    let count = 0;
    for (let c = 0; c < co.hi; c++) {
      if (co.stage[c] === Stage.Free || co.flight[c] !== f) continue;
      profiles.add(co.profile[c]!);
      count++;
    }
    expect(count).toBe(n);
    expect(co.generated).toBe(n);
    expect(profiles.size).toBeGreaterThanOrEqual(2);
  });

  it('without a terminal nothing is generated', () => {
    const sim = ownedSim();
    scheduleWide(sim);
    expect(sim.journeys.generated).toBe(0);
    expect(sim.journeys.active).toBe(0);
    expect(sim.journeys.hi).toBe(0);
  });

  it('pushback marks every passenger of the flight as missed', () => {
    const sim = terminalSim();
    const f = scheduleWide(sim);
    const pax = sim.business.paxFor(f);
    const co = sim.journeys;
    co.onPushback(f);
    expect(co.missed).toBe(pax);
    expect(co.active).toBe(0);
    expect(co.flActive[f]).toBe(0);
    expect(co.generated).toBe(co.boarded + co.missed + co.active);
    // The journeys were all on the wheel, so the unlink must have cleared every bucket they sat in.
    expect(co.wheelHead.every((h) => h === -1)).toBe(true);
    expect(co.hi).toBeGreaterThan(0);
    expect(freeSlots(co).length).toBe(co.hi);
  });

  it('a slot reused after its flight is Done drops the old cohorts as missed', () => {
    const sim = terminalSim();
    const f = scheduleWide(sim);
    const co = sim.journeys;
    const oldPax = sim.business.paxFor(f);
    co.flBoarded[f] = 5;
    sim.traffic.fState[f] = FlState.Done;
    const reused = scheduleWide(sim);
    expect(reused).toBe(f);
    expect(co.missed).toBe(oldPax);
    expect(co.generated).toBe(co.boarded + co.missed + co.active);
    expect(co.flBoarded[f]).toBe(0);
    expect(co.active).toBe(sim.business.paxFor(f));
  });

  it('a save restores the same hash and counters', () => {
    const a = terminalSim();
    scheduleWide(a);
    const data: unknown = JSON.parse(JSON.stringify(a.serialize()));
    const b = new Sim(a.seed, OPTIONS);
    b.restore(data);
    expect(b.stateHash()).toBe(a.stateHash());
    expect(b.journeys.generated).toBe(a.journeys.generated);
    expect(b.journeys.active).toBe(a.journeys.active);
    expect(b.journeys.missed).toBe(a.journeys.missed);
    expect(b.journeys.hi).toBe(a.journeys.hi);
  });

  it('the same seed and the same flights give the same hash', () => {
    const a = terminalSim();
    scheduleWide(a);
    const b = terminalSim();
    scheduleWide(b);
    expect(a.journeys.generated).toBeGreaterThan(0);
    expect(b.stateHash()).toBe(a.stateHash());
  });
});

/** Turnaround long enough that the passengers reach the gate desks before push back. */
const LONG_TURN_TICKS = 6000;
const RUN_TICKS = 6000;

function scheduleLong(sim: Sim): number {
  const f = sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 100, 0, LONG_TURN_TICKS, -1);
  expect(f).toBeGreaterThanOrEqual(0);
  return f;
}

/** Live journeys per stage, indexed by Stage value. Free slots are not counted. */
function stageCounts(co: Journeys): number[] {
  const out = Array.from({ length: Stage.Missed + 1 }, () => 0);
  for (let c = 0; c < co.hi; c++) {
    const st = co.stage[c];
    if (st !== Stage.Free) out[st] = (out[st] ?? 0) + 1;
  }
  return out;
}

function expectConserved(co: Journeys): void {
  expect(co.generated).toBe(co.boarded + co.missed + co.active);
}

/** Runs the sim and checks the passenger books every 100 ticks. Returns the highest stage seen. */
function runChecked(sim: Sim, ticks: number): number {
  let top = 0;
  for (let t = 0; t < ticks; t++) {
    sim.step();
    for (let c = 0; c < sim.journeys.hi; c++) top = Math.max(top, sim.journeys.stage[c]!);
    if (sim.tick % 100 === 0) expectConserved(sim.journeys);
  }
  return top;
}

describe('journey from curb to boarded', () => {
  it('passengers board and reach the airside stages', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    const top = runChecked(sim, RUN_TICKS);
    expect(sim.journeys.boarded).toBeGreaterThan(0);
    expect(top).toBeGreaterThanOrEqual(Stage.Airside);
  });

  it('generated equals boarded plus missed plus active through the run', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    runChecked(sim, RUN_TICKS);
    expect(sim.journeys.generated).toBeGreaterThan(0);
    expectConserved(sim.journeys);
  });

  it('two runs from one seed agree at 2000 ticks, with journeys leaving the curb', () => {
    const a = terminalSim();
    scheduleLong(a);
    const b = terminalSim();
    scheduleLong(b);
    for (let t = 0; t < 2000; t++) {
      a.step();
      b.step();
    }
    const counts = stageCounts(a.journeys);
    const live = counts.reduce((x, y) => x + y, 0);
    expect(live).toBeGreaterThan(counts[Stage.Curb]!);
    expect(a.stateHash()).toBe(b.stateHash());
  });

  it('a save taken mid journey restores and runs to the same hash', () => {
    const a = terminalSim();
    scheduleLong(a);
    let mid = false;
    for (let t = 0; t < RUN_TICKS && !mid; t++) {
      a.step();
      const counts = stageCounts(a.journeys);
      const queued = (counts[Stage.CheckIn] ?? 0) + (counts[Stage.Security] ?? 0) + (counts[Stage.Gate] ?? 0);
      const walking = (counts[Stage.ToCheckIn] ?? 0) + (counts[Stage.ToSecurity] ?? 0) + (counts[Stage.ToGate] ?? 0);
      mid = queued > 0 && walking > 0;
    }
    expect(mid).toBe(true);
    const data: unknown = JSON.parse(JSON.stringify(a.serialize()));
    const b = new Sim(a.seed, OPTIONS);
    b.restore(data);
    expect(b.stateHash()).toBe(a.stateHash());
    for (let t = 0; t < 1000; t++) {
      a.step();
      b.step();
    }
    expect(b.stateHash()).toBe(a.stateHash());
    for (let t = 0; t < 1000; t++) {
      a.step();
      b.step();
    }
    expect(b.stateHash()).toBe(a.stateHash());
  });

  it('erasing a check in desk with journeys queued there keeps the books and boarding', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    const g = sim.business.grids[0]!;
    const checkIn = FIXTURE_KEYS.indexOf('checkIn') + 1;
    let at = -1;
    for (let t = 0; t < RUN_TICKS && at < 0; t++) {
      sim.step();
      const sn = sim.business.serviceTable(g.id)!;
      for (let k = 0; k < sn.count; k++) if (sn.kind[k] === checkIn && sn.queueLen[k]! > 0) at = k;
    }
    expect(at).toBeGreaterThanOrEqual(0);
    const sn = sim.business.serviceTable(g.id)!;
    const lx = sn.lx[at]!;
    const ly = sn.ly[at]!;
    expect(run(sim, { type: 'terminalBuild', building: g.id, ox: g.ox, oy: g.oy, headingDeg: g.headingDeg, edit: { op: 'erase', x0: lx, y0: ly, x1: lx + 1, y1: ly + 1, variant: 0 } })).toEqual([]);
    runChecked(sim, RUN_TICKS);
    expect(sim.business.serviceTable(g.id)!.evictedCount).toBe(0);
    expect(sim.journeys.boarded).toBeGreaterThan(0);
  });

  it('an edit between wheel visits, saved before the next visit, restores to the same hash', () => {
    const a = terminalSim();
    scheduleLong(a);
    const g = a.business.grids[0]!;
    // Stop on a tick the wheel does not visit, with a journey walking, so the edit lands between visits.
    let ready = false;
    for (let t = 0; t < RUN_TICKS && !ready; t++) {
      a.step();
      ready = a.tick % 5 === 1 && (stageCounts(a.journeys)[Stage.ToCheckIn] ?? 0) > 0;
    }
    expect(ready).toBe(true);
    const before = a.business.serviceVersion;
    // A wall edit renumbers the service tables without evicting anyone.
    a.enqueue({ type: 'terminalBuild', building: g.id, ox: g.ox, oy: g.oy, headingDeg: g.headingDeg, edit: { op: 'wall', x0: 50, y0: 45, x1: 50, y1: 46, variant: 1 } });
    a.step();
    expect(a.business.serviceVersion).toBeGreaterThan(before);
    const data: unknown = JSON.parse(JSON.stringify(a.serialize()));
    const b = new Sim(a.seed, OPTIONS);
    b.restore(data);
    expect(b.stateHash()).toBe(a.stateHash());
    for (let t = 0; t < 300; t++) {
      a.step();
      b.step();
    }
    expect(b.stateHash()).toBe(a.stateHash());
  });

  it('a journey walking to check in records the walk between the curb and its node', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    const wg = sim.business.walkGraphs[0]!;
    const t = sim.business.serviceNodes[0]!;
    let found = false;
    for (let i = 0; i < RUN_TICKS && !found; i++) {
      sim.step();
      for (let c = 0; c < sim.journeys.hi && !found; c++) {
        if (sim.journeys.stage[c] !== Stage.ToCheckIn || sim.journeys.node[c]! < 0) continue;
        const co = sim.journeys;
        const from = sim.business.curbNode(0);
        const to = t.walkNode[co.node[c]!]!;
        expect(co.walkStart[c]).toBeGreaterThanOrEqual(0);
        expect(co.walkStart[c]).toBeLessThanOrEqual(sim.tick);
        expect([co.walkFromX[c], co.walkFromY[c]]).toEqual([wg.nodeX[from], wg.nodeY[from]]);
        expect([co.walkToX[c], co.walkToY[c]]).toEqual([wg.nodeX[to], wg.nodeY[to]]);
        found = true;
      }
    }
    expect(found).toBe(true);
  });

  it('two runs with walkers agree on the hash and record walks', () => {
    const a = terminalSim();
    scheduleLong(a);
    const b = terminalSim();
    scheduleLong(b);
    let walked = false;
    for (let i = 0; i < 2000; i++) {
      a.step();
      b.step();
      for (let c = 0; c < a.journeys.hi; c++) if (a.journeys.walkStart[c]! >= 0) walked = true;
    }
    expect(walked).toBe(true);
    expect(a.stateHash()).toBe(b.stateHash());
  });

  it('a version 26 save loads with no walk recorded', () => {
    const a = terminalSim();
    scheduleLong(a);
    for (let i = 0; i < 1500; i++) a.step();
    const data = JSON.parse(JSON.stringify(a.serialize())) as { version: number; cohorts: { hi: number; arrays: Record<string, string> } };
    asPre54(data);
    expect(data.cohorts.hi).toBeGreaterThan(0);
    data.version = 26;
    for (const k of ['walkFromX', 'walkFromY', 'walkToX', 'walkToY', 'walkStart']) delete data.cohorts.arrays[k];
    const b = new Sim(a.seed, OPTIONS);
    b.restore(data);
    for (let c = 0; c < b.journeys.hi; c++) expect(b.journeys.walkStart[c]).toBe(-1);
  });
});

const BOARD_HOLD_TICKS = gameSecondsToTicks(PROFILES.boardingHoldS);
const SMALL = AIRCRAFT.findIndex((a) => a.id === 'atr72_600');
/** Turnaround that lets every passenger of a small aircraft board. */
const FULL_TURN_TICKS = 50000;
const ARRIVE_TICKS = 4000;
const DEPART_TICKS = 100000;
const PASSENGERS = LEDGER_CATEGORIES.indexOf('passengers');
const BUSY = { checkIn: 16, security: 3, gateDesk: 4, belt: 0 } as const;

function ledgerPassengers(sim: Sim): number {
  return sim.business.payload(sim.traffic.nowTick).today[PASSENGERS]!;
}

/** Steps until the condition holds, at most maxTicks steps. False when it never held. */
function stepUntil(sim: Sim, done: () => boolean, maxTicks: number): boolean {
  for (let t = 0; t < maxTicks; t++) {
    if (done()) return true;
    sim.step();
  }
  return done();
}

/** Hold ticks of the aircraft flying flight f, -1 when no aircraft flies it. */
function holdOf(sim: Sim, f: number): number {
  const t = sim.traffic;
  for (let i = 0; i < t.active.length; i++) if (t.active[i] && t.flight[i] === f) return t.boardHold[i]!;
  return -1;
}

/** Steps through the turnaround and the push back. Returns the passengers ledger gain of the departure. */
function departureGain(sim: Sim, f: number): number {
  expect(stepUntil(sim, () => sim.traffic.fState[f] === FlState.OnGround, ARRIVE_TICKS)).toBe(true);
  const before = ledgerPassengers(sim);
  expect(stepUntil(sim, () => sim.traffic.fState[f] === FlState.Departing, DEPART_TICKS)).toBe(true);
  return ledgerPassengers(sim) - before;
}

/** Two busy terminals south of the test apron. Flights alternate between them by flight index. */
function twoTerminalSim(): Sim {
  const sim = terminalSim(undefined, BUSY);
  expect(buildTestTerminal(sim, { ...BUSY, atc: false, at: { x: 3960, y: 5600 } })).toEqual([]);
  return sim;
}

const HOLD_TURN_CANDIDATES = [1500, 1750, 2000, 2250, 2500, 2750, 3000, 3500, 4000];
let holdTurnCache: number | undefined;

/**
 * Turnaround length that ends while some passengers are at the gate desks, so the push back holds.
 * The length is found by search, so a change to walk lengths or service times does not break these tests.
 */
function holdTurnTicks(): number {
  if (holdTurnCache !== undefined) return holdTurnCache;
  for (const candidate of HOLD_TURN_CANDIDATES) {
    const sim = terminalSim(undefined, BUSY);
    const f = sim.traffic.scheduleArrival(SMALL, sim.traffic.nowTick + 100, 0, candidate, -1);
    let held = false;
    for (let t = 0; t < DEPART_TICKS && !held && sim.traffic.fState[f] !== FlState.Departing; t++) {
      sim.step();
      held = holdOf(sim, f) > 0;
    }
    if (held) {
      holdTurnCache = candidate;
      return candidate;
    }
  }
  throw new Error(`no turnaround of ${HOLD_TURN_CANDIDATES.join(', ')} ticks holds the push back`);
}

describe('gate lounge (PX3)', () => {
  it('groups wait in the lounge of their gate before the aircraft lands and queue only once it is on the ground', () => {
    const sim = terminalSim();
    const f = sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 60 * TICKS_PER_MINUTE, 0, LONG_TURN_TICKS, -1);
    expect(f).toBeGreaterThanOrEqual(0);
    // Planned ahead, as the stand planner does for scheduled flights.
    sim.traffic.fStand[f] = sim.airfield.data.stands[0]!.id;
    const co = sim.journeys;
    let lounged = 0;
    let gated = 0;
    for (let t = 0; t < 300 * TICKS_PER_MINUTE && gated === 0; t++) {
      sim.step();
      const onGround = sim.traffic.fState[f] === FlState.OnGround;
      for (let c = 0; c < co.hi; c++) {
        if (co.flight[c] !== f) continue;
        const st = co.stage[c]!;
        if (st === Stage.Gate) {
          // Boarding opens with the aircraft on the ground: nobody lines up at the desk before.
          expect(onGround).toBe(true);
          gated++;
        }
        // A group that set off before the landing may still be on its way to the lounge after it.
        if (st === Stage.ToLounge && !onGround) lounged++;
      }
    }
    expect(lounged).toBeGreaterThan(0);
    expect(gated).toBeGreaterThan(0);
  });

  it('keeps two runs from one seed identical', () => {
    const hashes = [0, 1].map(() => {
      const sim = terminalSim();
      sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 30 * TICKS_PER_MINUTE, 0, LONG_TURN_TICKS, -1);
      for (let t = 0; t < 2000; t++) sim.step();
      return sim.stateHash();
    });
    expect(hashes[1]).toBe(hashes[0]);
  });
});

describe('boarding and departure revenue', () => {
  it('an adequate terminal boards every passenger, and the departure pays for each of them', () => {
    const sim = terminalSim(undefined, BUSY);
    const f = sim.traffic.scheduleArrival(SMALL, sim.traffic.nowTick + 100, 0, FULL_TURN_TICKS, -1);
    const pax = sim.business.paxFor(f);
    const gain = departureGain(sim, f);
    const co = sim.journeys;
    expect(co.flBoarded[f]).toBe(pax);
    expect(co.boarded).toBe(pax);
    expect(co.missed).toBe(0);
    expect(gain).toBe(pax * BUSINESS.fees.passengerDeparting);
    expectConserved(co);
  });

  it('one check in desk and a short turnaround: some board, the rest miss, and revenue counts boarded only', () => {
    const sim = terminalSim(undefined, { checkIn: 1, security: 2, gateDesk: 2 });
    const f = sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 100, 0, 5000, -1);
    const pax = sim.business.paxFor(f);
    const gain = departureGain(sim, f);
    const co = sim.journeys;
    expect(co.flBoarded[f]).toBeGreaterThan(0);
    expect(co.missed).toBeGreaterThan(0);
    expect(co.flBoarded[f]).toBeLessThan(pax);
    expect(gain).toBe(co.flBoarded[f]! * BUSINESS.fees.passengerDeparting);
    expectConserved(co);
  });

  it('passengers at the gate desks hold the push back, at most the hold limit', () => {
    const sim = terminalSim(undefined, BUSY);
    const f = sim.traffic.scheduleArrival(SMALL, sim.traffic.nowTick + 100, 0, holdTurnTicks(), -1);
    let maxHold = 0;
    let gateAtHold = -1;
    for (let t = 0; t < DEPART_TICKS && sim.traffic.fState[f] !== FlState.Departing; t++) {
      sim.step();
      const h = holdOf(sim, f);
      if (h > 0 && gateAtHold < 0) gateAtHold = sim.journeys.flGate[f]!;
      maxHold = Math.max(maxHold, h);
    }
    expect(sim.traffic.fState[f]).toBe(FlState.Departing);
    expect(maxHold).toBeGreaterThan(0);
    // The hold begins only while a cohort walks to or queues at a gate desk.
    expect(gateAtHold).toBeGreaterThan(0);
    expect(maxHold).toBeLessThanOrEqual(BOARD_HOLD_TICKS);
  });

  it('a turnaround with no passenger at a gate desk does not hold', () => {
    const sim = ownedSim();
    buildTestAirport(sim);
    const f = sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 100, 0, 600, -1);
    let maxHold = 0;
    for (let t = 0; t < DEPART_TICKS && sim.traffic.fState[f] !== FlState.Departing; t++) {
      sim.step();
      maxHold = Math.max(maxHold, holdOf(sim, f));
    }
    expect(sim.traffic.fState[f]).toBe(FlState.Departing);
    expect(sim.journeys.generated).toBe(0);
    expect(maxHold).toBe(0);
  });

  it('a terminal demolished mid journey misses its passengers, and the other terminal keeps boarding', () => {
    const sim = twoTerminalSim();
    const fA = sim.traffic.scheduleArrival(SMALL, sim.traffic.nowTick + 100, 0, FULL_TURN_TICKS, -1);
    const fB = sim.traffic.scheduleArrival(SMALL, sim.traffic.nowTick + 100, 0, FULL_TURN_TICKS, -1);
    expect(sim.business.paxGrid(fA)).not.toBe(sim.business.paxGrid(fB));
    const co = sim.journeys;
    const paxA = sim.business.paxFor(fA);
    const paxB = sim.business.paxFor(fB);
    expect(stepUntil(sim, () => co.flActive[fA]! > 0 && co.boarded === 0, 10)).toBe(true);
    const gA = sim.business.grids[sim.business.paxGrid(fA)]!;
    expect(run(sim, { type: 'demolishTerminal', id: gA.id })).toEqual([]);
    expect(co.flActive[fA]).toBe(0);
    expect(co.flBoarded[fA]).toBe(0);
    expect(co.missed).toBe(paxA);
    expectConserved(co);
    const gain = departureGain(sim, fB);
    expect(co.flBoarded[fB]).toBe(paxB);
    expect(gain).toBe(paxB * BUSINESS.fees.passengerDeparting);
    expectConserved(co);
  });

  it('two runs from one seed agree at 2000 ticks with a turnaround scheduled', () => {
    const a = terminalSim(undefined, BUSY);
    a.traffic.scheduleArrival(SMALL, a.traffic.nowTick + 100, 0, holdTurnTicks(), -1);
    const b = terminalSim(undefined, BUSY);
    b.traffic.scheduleArrival(SMALL, b.traffic.nowTick + 100, 0, holdTurnTicks(), -1);
    for (let t = 0; t < 2000; t++) {
      a.step();
      b.step();
    }
    expect(a.journeys.generated).toBeGreaterThan(0);
    expect(a.stateHash()).toBe(b.stateHash());
  });

  it('a save taken while a turnaround holds restores and runs to the same hash', () => {
    const a = terminalSim(undefined, BUSY);
    const f = a.traffic.scheduleArrival(SMALL, a.traffic.nowTick + 100, 0, holdTurnTicks(), -1);
    expect(stepUntil(a, () => holdOf(a, f) > 0, DEPART_TICKS)).toBe(true);
    const data: unknown = JSON.parse(JSON.stringify(a.serialize()));
    const b = new Sim(a.seed, OPTIONS);
    b.restore(data);
    expect(holdOf(b, f)).toBe(holdOf(a, f));
    expect(b.stateHash()).toBe(a.stateHash());
    for (let t = 0; t < 1000; t++) {
      a.step();
      b.step();
    }
    expect(b.stateHash()).toBe(a.stateHash());
  });
});

/** Steps until a journey queues and another walks, at most maxTicks steps. */
/** Two waves of long arrivals, so the terminal queues at more than one desk at once. */
function scheduleCrowd(sim: Sim): void {
  for (const offset of [0, 0, 400, 400]) {
    const f = sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 100 + offset, 0, LONG_TURN_TICKS, -1);
    expect(f).toBeGreaterThanOrEqual(0);
  }
}

/** True when the queue cells of node a and node b share a cell. */
function queuesShareCell(tb: ServiceNodes, a: number, b: number): boolean {
  const oa = tb.qCellOffset[a]!;
  const ob = tb.qCellOffset[b]!;
  for (let i = 0; i < tb.qCellLen[a]!; i++) {
    for (let j = 0; j < tb.qCellLen[b]!; j++) {
      if (tb.qCellX[oa + i] === tb.qCellX[ob + j] && tb.qCellY[oa + i] === tb.qCellY[ob + j]) return true;
    }
  }
  return false;
}

/** Steps until a node has three queued journeys and another queued node shares a queue cell with it. */
function stepToSharedQueues(sim: Sim, maxTicks: number): boolean {
  const pairs: [ServiceNodes, number, number][] = [];
  for (const g of sim.business.grids) {
    const tb = sim.business.serviceTable(g.id);
    if (!tb) continue;
    for (let k = 0; k < tb.count; k++) {
      for (let j = 0; j < tb.count; j++) {
        if (j !== k && queuesShareCell(tb, k, j)) pairs.push([tb, k, j]);
      }
    }
  }
  if (pairs.length === 0) return false;
  for (let t = 0; t < maxTicks; t++) {
    sim.step();
    for (const [tb, k, j] of pairs) {
      if (tb.qCount[k]! >= 3 && tb.qCount[j]! >= 1) return true;
    }
  }
  return false;
}

function stepToMidJourney(sim: Sim, maxTicks: number): boolean {
  for (let t = 0; t < maxTicks; t++) {
    sim.step();
    const counts = stageCounts(sim.journeys);
    const queued = (counts[Stage.CheckIn] ?? 0) + (counts[Stage.Security] ?? 0) + (counts[Stage.Gate] ?? 0);
    const walking = (counts[Stage.ToCheckIn] ?? 0) + (counts[Stage.ToSecurity] ?? 0) + (counts[Stage.ToGate] ?? 0);
    if (queued > 0 && walking > 0) return true;
  }
  return false;
}

/** Entries of the people sample that are journeys. Staff entries (T68) come after them and carry ids from STAFF_ID_BASE. */
function cohortEntries(views: SnapshotViews): number {
  const n = views.header[SnapHeader.PeopleCount]!;
  for (let i = 0; i < n; i++) if (views.peopleId[i]! >= STAFF_ID_BASE) return i;
  return n;
}

/** One string per node of its served and queued slots, to tell whether a queue held still. */
function nodeSignatures(t: ServiceNodes | null | undefined): string[] {
  const out: string[] = [];
  if (!t) return out;
  for (let k = 0; k < t.count; k++) {
    const ids = [t.serving[k]!];
    for (let i = 0; i < t.qCount[k]!; i++) ids.push(t.qPax[k * t.slots + ((t.qHead[k]! + i) % t.slots)]!);
    out.push(ids.join(','));
  }
  return out;
}

/** True when passenger q stands queued on a spot of a drawn queue line, not in the crowd past its end. */
function onLineSpot(sim: Sim, q: number): boolean {
  const s = sim.journeys.passengers;
  if (s.mode[q] !== PAX_MODE.Queued || Math.hypot(s.gx[q]! - s.x[q]!, s.gy[q]! - s.y[q]!) > PROFILES.paxMotion.arriveM) return false;
  const g = sim.business.grids[s.pgrid[q]!];
  const t = g ? sim.business.serviceTable(g.id) : null;
  if (!t) return false;
  for (let k = 0; k < t.count; k++) {
    for (let j = 0; j < t.qLineLen[k]!; j++) {
      const at = k * t.slots + j;
      if (Math.abs(s.gx[q]! / TERMINAL_CELL_M - (t.qLineX[at]! + 0.5)) < 1e-3 && Math.abs(s.gy[q]! / TERMINAL_CELL_M - (t.qLineY[at]! + 0.5)) < 1e-3) return true;
    }
  }
  return false;
}

/** Journey of the passenger that entry i of the people sample shows. */
function groupOf(_sim: Sim, views: SnapshotViews, i: number): number {
  return views.peopleId[i]!;
}

/** Heading step of the passenger store as a unit vector in the grid frame. */
function headingVector(step: number): [number, number] {
  const a = (step * 2 * Math.PI) / 256;
  return [Math.cos(a), Math.sin(a)];
}

/** Passengers of the queue slot id: the members of a journey in order, or the one passenger of an orphan. */
function membersOf(sim: Sim, id: number): number[] {
  const co = sim.journeys;
  if (id >= co.paxBase) return [id - co.paxBase];
  const out: number[] = [];
  for (let m = 0; m < 1; m++) {
    const q = id;
    if (q >= 0) out.push(q);
  }
  return out;
}

describe('snapshot sample of journey positions', () => {
  it('samples queued journeys inside the terminal bounds', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    expect(stepToMidJourney(sim, RUN_TICKS)).toBe(true);
    const views = createSnapshotViews(createSnapshotBuffer());
    sim.writeSnapshot(views);
    const n = cohortEntries(views);
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThanOrEqual(Math.min(PROFILES.sampleCap, SNAPSHOT_PEOPLE_CAPACITY));
    const g = sim.business.grids[0]!;
    const corners = [
      cornerWorld(g, g.x0, g.y0),
      cornerWorld(g, g.x0 + g.w, g.y0),
      cornerWorld(g, g.x0, g.y0 + g.h),
      cornerWorld(g, g.x0 + g.w, g.y0 + g.h),
    ];
    const minX = Math.min(...corners.map((p) => p.x)) - 2;
    const maxX = Math.max(...corners.map((p) => p.x)) + 2;
    const minY = Math.min(...corners.map((p) => p.y)) - 2;
    const maxY = Math.max(...corners.map((p) => p.y)) + 2;
    for (let i = 0; i < n; i++) {
      expect(views.peopleX[i]).toBeGreaterThanOrEqual(minX);
      expect(views.peopleX[i]).toBeLessThanOrEqual(maxX);
      expect(views.peopleY[i]).toBeGreaterThanOrEqual(minY);
      expect(views.peopleY[i]).toBeLessThanOrEqual(maxY);
    }
    let anySeed = false;
    for (let i = 0; i < n; i++) {
      if (views.peopleSeed[i] !== 0) anySeed = true;
    }
    expect(anySeed).toBe(true);
    const queuedStages: number[] = [Stage.CheckIn, Stage.Security, Stage.Gate];
    const walkingStages: number[] = [Stage.ToCheckIn, Stage.ToSecurity, Stage.ToGate];
    for (let i = 0; i < n; i++) {
      const stage = sim.journeys.stage[groupOf(sim, views, i)]!;
      // A passenger walks to its spot in the line or the dwell ring, so any mode but seated is possible (PX7).
      expect([PEOPLE_MODE.Queued, PEOPLE_MODE.Walking, PEOPLE_MODE.Dwelling]).toContain(views.peopleMode[i]);
      expect([...queuedStages, ...walkingStages]).toContain(stage);
    }
  });

  it('queued figures stand single file 1.9 m apart and face the cell ahead, next to a shared queue (PX1)', () => {
    const sim = terminalSim();
    scheduleCrowd(sim);
    expect(stepToSharedQueues(sim, RUN_TICKS * 4)).toBe(true);
    // Goals follow the queue every 5 ticks, so only nodes whose queue held still over that beat are checked.
    const before = sim.business.grids.map((g) => nodeSignatures(sim.business.serviceTable(g.id)));
    for (let i = 0; i < 5; i++) sim.step();
    const views = createSnapshotViews(createSnapshotBuffer());
    sim.writeSnapshot(views);
    const n = cohortEntries(views);
    expect(n).toBeGreaterThanOrEqual(3);
    const queued = (i: number): boolean => views.peopleMode[i] === PEOPLE_MODE.Queued && onLineSpot(sim, views.peopleId[i]!);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (!queued(i) || !queued(j)) continue;
        expect(Math.hypot(views.peopleX[i]! - views.peopleX[j]!, views.peopleY[i]! - views.peopleY[j]!)).toBeGreaterThanOrEqual(1.9);
      }
    }
    // Every queued passenger has the goal of its node's line spot at its rank, behind the served group at a desk, facing the spot ahead.
    const s = sim.journeys.passengers;
    let matched = 0;
    for (const [gi, g] of sim.business.grids.entries()) {
      const t = sim.business.serviceTable(g.id);
      if (!t) continue;
      const still = nodeSignatures(t);
      for (let k = 0; k < t.count; k++) {
        if (t.qLineLen[k] === 0 || still[k] !== before[gi]![k]) continue;
        const through = t.passX0[k] !== t.passX1[k] || t.passY0[k] !== t.passY1[k];
        const skip = !through && t.serving[k]! >= 0 ? 1 : 0;
        let j = skip;
        for (let i = 0; i < t.qCount[k]! && j < t.qLineLen[k]!; i++) {
          const id = t.qPax[k * t.slots + ((t.qHead[k]! + i) % t.slots)]!;
          for (const q of membersOf(sim, id)) {
            if (j >= t.qLineLen[k]!) break;
            const sx = t.qLineX[k * t.slots + j]! + 0.5;
            const sy = t.qLineY[k * t.slots + j]! + 0.5;
            expect(Math.hypot(s.gx[q]! / TERMINAL_CELL_M - sx, s.gy[q]! / TERMINAL_CELL_M - sy)).toBeLessThan(1e-3);
            const ahead =
              j === 0
                ? through
                  ? [Math.floor(t.passX0[k]!) + 0.5, Math.floor(t.passY0[k]!) + 0.5]
                  : [t.lx[k]! + 0.5, t.ly[k]! + 0.5]
                : [t.qLineX[k * t.slots + j - 1]! + 0.5, t.qLineY[k * t.slots + j - 1]! + 0.5];
            const len = Math.hypot(ahead[0]! - sx, ahead[1]! - sy);
            const [hx, hy] = headingVector(s.gHead[q]!);
            if (len > 1e-6) expect((hx * (ahead[0]! - sx)) / len + (hy * (ahead[1]! - sy)) / len).toBeGreaterThan(0.7);
            j++;
            matched++;
          }
        }
      }
    }
    expect(matched).toBeGreaterThan(0);
  });

  it('the group being served is drawn at its node (PX1)', () => {
    const sim = terminalSim();
    scheduleCrowd(sim);
    expect(stepToSharedQueues(sim, RUN_TICKS * 4)).toBe(true);
    const views = createSnapshotViews(createSnapshotBuffer());
    sim.writeSnapshot(views);
    const s = sim.journeys.passengers;
    let checked = 0;
    for (const g of sim.business.grids) {
      const t = sim.business.serviceTable(g.id);
      if (!t) continue;
      for (let k = 0; k < t.count; k++) {
        const c = t.serving[k]!;
        if (c < 0) continue;
        for (const q of membersOf(sim, c)) {
          // Within 1.5 m of the pass point, which the served group moves along as its service runs.
          const gx = s.gx[q]! / TERMINAL_CELL_M;
          const gy = s.gy[q]! / TERMINAL_CELL_M;
          const dx = t.passX1[k]! - t.passX0[k]!;
          const dy = t.passY1[k]! - t.passY0[k]!;
          const len2 = dx * dx + dy * dy;
          const u = len2 > 0 ? Math.min(1, Math.max(0, ((gx - t.passX0[k]!) * dx + (gy - t.passY0[k]!) * dy) / len2)) : 0;
          const onSegment = Math.hypot(gx - (t.passX0[k]! + u * dx), gy - (t.passY0[k]! + u * dy));
          expect(onSegment * TERMINAL_CELL_M).toBeLessThan(1.5);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('every walker on its way is sampled once (PX1)', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    expect(stepToMidJourney(sim, RUN_TICKS)).toBe(true);
    const views = createSnapshotViews(createSnapshotBuffer());
    sim.writeSnapshot(views);
    const n = cohortEntries(views);
    expect(n).toBeLessThan(Math.min(PROFILES.sampleCap, SNAPSHOT_PEOPLE_CAPACITY));
    const ids = new Set<number>();
    const shownGroups = new Set<number>();
    let walkers = 0;
    for (let i = 0; i < n; i++) {
      expect(ids.has(views.peopleId[i]!)).toBe(false);
      ids.add(views.peopleId[i]!);
      shownGroups.add(groupOf(sim, views, i));
      if (views.peopleMode[i] === 1) walkers++;
    }
    expect(walkers).toBeGreaterThan(0);
    const wg = sim.business.walkGraphs[0]!;
    const walking: number[] = [Stage.ToCheckIn, Stage.ToSecurity, Stage.ToGate];
    for (let c = 0; c < sim.journeys.stage.length; c++) {
      if (!walking.includes(sim.journeys.stage[c]!) || sim.journeys.walkStart[c]! < 0) continue;
      const from = nearestNode(wg, cellAt(wg, sim.journeys.walkFromX[c]!, sim.journeys.walkFromY[c]!));
      const to = nearestNode(wg, cellAt(wg, sim.journeys.walkToX[c]!, sim.journeys.walkToY[c]!));
      const speed = PROFILES.profiles[PROFILE_KEYS[sim.journeys.profile[c]!]!].walkSpeed;
      const walked = ((sim.tick - sim.journeys.walkStart[c]!) * speed) / 10;
      if (from < 0 || to < 0 || walked >= walkDistance(wg, from, to)) continue;
      expect(shownGroups.has(c)).toBe(true);
    }
  });

  it('a walker with route left gets closer to the cell it walks to over 60 ticks', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    const views = createSnapshotViews(createSnapshotBuffer());
    const wg = sim.business.walkGraphs[0]!;
    const grid = sim.business.grids[0]!;
    const toNode = (c: number): number => nearestNode(wg, cellAt(wg, sim.journeys.walkToX[c]!, sim.journeys.walkToY[c]!));
    /** Walk distance from the node nearest to the world point to the walk target of journey c. */
    const remaining = (x: number, y: number, c: number): number => {
      let best = 0;
      let bestD = Infinity;
      for (let k = 0; k < wg.nodeCount; k++) {
        const p = cornerWorld(grid, wg.nodeX[k]! + 0.5, wg.nodeY[k]! + 0.5);
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      }
      return walkDistance(wg, best, toNode(c));
    };
    let id = -1;
    let d0 = 0;
    for (let t = 0; t < RUN_TICKS && id < 0; t++) {
      sim.step();
      sim.writeSnapshot(views);
      for (let i = 0; i < cohortEntries(views); i++) {
        if (views.peopleMode[i] !== 1) continue;
        const c = views.peopleId[i]!;
        const from = nearestNode(wg, cellAt(wg, sim.journeys.walkFromX[c]!, sim.journeys.walkFromY[c]!));
        const speed = PROFILES.profiles[PROFILE_KEYS[sim.journeys.profile[c]!]!].walkSpeed;
        const left = walkDistance(wg, from, toNode(c)) - ((sim.tick - sim.journeys.walkStart[c]!) * speed) / 10;
        if ((left / speed) * 10 < 150) continue;
        id = c;
        d0 = remaining(views.peopleX[i]!, views.peopleY[i]!, c);
        break;
      }
    }
    expect(id).toBeGreaterThanOrEqual(0);
    for (let t = 0; t < 60; t++) sim.step();
    sim.writeSnapshot(views);
    expect([Stage.ToCheckIn, Stage.ToSecurity, Stage.ToGate]).toContain(sim.journeys.stage[id]);
    let d1 = -1;
    for (let i = 0; i < cohortEntries(views); i++) {
      if (views.peopleId[i] === id) d1 = remaining(views.peopleX[i]!, views.peopleY[i]!, id);
    }
    expect(d1).toBeGreaterThanOrEqual(0);
    expect(d1).toBeLessThan(d0);
  });

  it('an airside journey is sampled standing or seated near the node it walked to, ids unique', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    const views = createSnapshotViews(createSnapshotBuffer());
    const reach = (PROFILES.walkSample.dwellRingCells + 1) * 2 * Math.SQRT2;
    let checked = 0;
    for (let t = 0; t < RUN_TICKS && checked === 0; t++) {
      sim.step();
      if (sim.tick % 10 !== 0) continue;
      sim.writeSnapshot(views);
      const ids = new Set<number>();
      for (let i = 0; i < cohortEntries(views); i++) {
        const c = groupOf(sim, views, i);
        expect(ids.has(views.peopleId[i]!)).toBe(false);
        ids.add(views.peopleId[i]!);
        const mode = views.peopleMode[i];
        if (sim.journeys.stage[c] !== Stage.Airside || (mode !== PEOPLE_MODE.Dwelling && mode !== PEOPLE_MODE.Seated)) continue;
        const g = sim.business.grids[sim.journeys.building[c]!]!;
        const to = cornerWorld(g, sim.journeys.walkToX[c]! + 0.5, sim.journeys.walkToY[c]! + 0.5);
        // Standing near the node, or seated within the seat reach of it (PX2).
        const limit = mode === PEOPLE_MODE.Seated ? (PROFILES.walkSample.seatReachCells + 2) * 2 * Math.SQRT2 : reach;
        expect(Math.hypot(views.peopleX[i]! - to.x, views.peopleY[i]! - to.y)).toBeLessThanOrEqual(limit);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('airside passengers sit on free seats near where they wait, one passenger per seat (PX2)', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    const views = createSnapshotViews(createSnapshotBuffer());
    const g = sim.business.grids[0]!;
    const sp = seatSpots(g);
    expect(sp.count).toBeGreaterThan(0);
    let seated = 0;
    for (let t = 0; t < RUN_TICKS && seated === 0; t++) {
      sim.step();
      if (sim.tick % 10 !== 0) continue;
      sim.writeSnapshot(views);
      const used = new Set<number>();
      const store = sim.journeys.passengers;
      for (let i = 0; i < cohortEntries(views); i++) {
        if (views.peopleMode[i] !== PEOPLE_MODE.Seated) continue;
        const q = views.peopleId[i]!;
        expect(sim.journeys.stage[q]).toBe(Stage.Airside);
        // Each seated passenger sits on its own seat and no seat holds two.
        const seat = store.seat[q]!;
        expect(seat).toBeGreaterThanOrEqual(0);
        expect(seat).toBeLessThan(sp.count);
        expect(used.has(seat)).toBe(false);
        used.add(seat);
        const at = cornerWorld(g, sp.x[seat]!, sp.y[seat]!);
        expect(Math.hypot(views.peopleX[i]! - at.x, views.peopleY[i]! - at.y)).toBeLessThanOrEqual(PROFILES.paxMotion.arriveM + 1e-3);
        seated++;
      }
    }
    expect(seated).toBeGreaterThan(0);
  });

  it('a sample from resumed trails equals one from fresh caches', () => {
    const a = terminalSim();
    const b = terminalSim();
    scheduleLong(a);
    scheduleLong(b);
    expect(stepToMidJourney(a, RUN_TICKS)).toBe(true);
    expect(stepToMidJourney(b, RUN_TICKS)).toBe(true);
    const va = createSnapshotViews(createSnapshotBuffer());
    const vb = createSnapshotViews(createSnapshotBuffer());
    for (let round = 0; round < 30; round++) {
      for (let t = 0; t < 5; t++) {
        a.step();
        b.step();
      }
      a.writeSnapshot(va);
    }
    a.writeSnapshot(va);
    b.writeSnapshot(vb);
    const n = va.header[SnapHeader.PeopleCount]!;
    expect(n).toBeGreaterThan(0);
    expect(vb.header[SnapHeader.PeopleCount]).toBe(n);
    for (let i = 0; i < n; i++) {
      expect(vb.peopleX[i]).toBe(va.peopleX[i]);
      expect(vb.peopleY[i]).toBe(va.peopleY[i]);
      expect(vb.peopleHeading[i]).toBe(va.peopleHeading[i]);
      expect(vb.peopleId[i]).toBe(va.peopleId[i]);
      expect(vb.peopleMode[i]).toBe(va.peopleMode[i]);
    }
  });

  it('a save without cohort state still samples shared queues 1.9 m apart', () => {
    const built = terminalSim();
    const data = JSON.parse(JSON.stringify(built.serialize())) as Record<string, unknown>;
    delete data.journeys;
    const sim = new Sim(built.seed, OPTIONS);
    sim.restore(data);
    scheduleCrowd(sim);
    expect(stepToSharedQueues(sim, RUN_TICKS * 4)).toBe(true);
    const views = createSnapshotViews(createSnapshotBuffer());
    sim.writeSnapshot(views);
    const n = cohortEntries(views);
    expect(n).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (!onLineSpot(sim, views.peopleId[i]!) || !onLineSpot(sim, views.peopleId[j]!)) continue;
        const dx = views.peopleX[i]! - views.peopleX[j]!;
        const dy = views.peopleY[i]! - views.peopleY[j]!;
        expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(1.9);
      }
    }
  });

  it('the rank 0 figure of a node faces the node', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    expect(stepToMidJourney(sim, RUN_TICKS)).toBe(true);
    const s = sim.journeys.passengers;
    let checked = 0;
    for (let tick = 0; tick < RUN_TICKS && checked === 0; tick++) {
      sim.step();
      for (const [gi, g] of sim.business.grids.entries()) {
        const t = sim.business.serviceTable(g.id);
        if (!t) continue;
        for (let k = 0; k < t.count; k++) {
          if (t.qCount[k] === 0 || t.qCellLen[k] === 0) continue;
          const off = t.qCellOffset[k]!;
          const fx = t.qCellX[off]! + 0.5;
          const fy = t.qCellY[off]! + 0.5;
          const nx = t.lx[k]! + 0.5 - fx;
          const ny = t.ly[k]! + 0.5 - fy;
          const len = Math.hypot(nx, ny);
          if (len < 1e-6) continue;
          for (let q = 0; q < s.hi; q++) {
            if (s.mode[q] !== PAX_MODE.Queued || s.pgrid[q] !== gi) continue;
            if (Math.abs(s.gx[q]! / TERMINAL_CELL_M - fx) > 1e-3 || Math.abs(s.gy[q]! / TERMINAL_CELL_M - fy) > 1e-3) continue;
            const [hx, hy] = headingVector(s.gHead[q]!);
            expect((hx * nx) / len + (hy * ny) / len).toBeGreaterThan(0.9);
            checked++;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('the people seed and heading samples repeat for the same seed and ticks', () => {
    const sampleOf = (): SnapshotViews => {
      const sim = terminalSim('people-sample');
      scheduleLong(sim);
      expect(stepToMidJourney(sim, RUN_TICKS)).toBe(true);
      const views = createSnapshotViews(createSnapshotBuffer());
      sim.writeSnapshot(views);
      return views;
    };
    const a = sampleOf();
    const b = sampleOf();
    const n = a.header[SnapHeader.PeopleCount]!;
    expect(b.header[SnapHeader.PeopleCount]).toBe(n);
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      expect(b.peopleSeed[i]).toBe(a.peopleSeed[i]);
      expect(b.peopleHeading[i]).toBe(a.peopleHeading[i]);
    }
  });

  it('no journeys give a sample of zero', () => {
    const sim = ownedSim();
    buildTestAirport(sim);
    const views = createSnapshotViews(createSnapshotBuffer());
    sim.writeSnapshot(views);
    expect(views.header[SnapHeader.PeopleCount]).toBe(0);
  });

  it('writing a snapshot does not change the state hash', () => {
    const sim = terminalSim();
    scheduleLong(sim);
    expect(stepToMidJourney(sim, RUN_TICKS)).toBe(true);
    const before = sim.stateHash();
    sim.writeSnapshot(createSnapshotViews(createSnapshotBuffer()));
    expect(sim.stateHash()).toBe(before);
  });
});

describe('journey members', () => {
  it('every cohort holds one passenger and members are seeded from the recipe seed', () => {
    const sim = terminalSim();
    for (let i = 0; i < 6; i++) scheduleLong(sim);
    const co = sim.journeys;
    expect(co.hi).toBeGreaterThan(20);
    for (let c = 0; c < co.hi; c++) {
      expect(co.satisfaction[c]).toBe(100);
      // A group spawns its passengers when it reaches the curb.
      expect(co.spawned(c)).toBe(false);
      expect(co.spawn(c)).toBe(true);
      for (let i = 0; i < 1; i++) {
        const q = c;
        expect(q).toBe(c);
        expect(co.passengers.seed[q]).toBe(memberSeedOf(co.recipeSeed[c]!, i));
        expect(co.passengers.sat[q]).toBe(100);
      }
    }
  });

  it('is deterministic over 2000 ticks with journeys past the curb', () => {
    const make = (): Sim => {
      const sim = terminalSim('MEMBERS');
      scheduleLong(sim);
      for (let i = 0; i < 2000; i++) sim.step();
      return sim;
    };
    const a = make();
    const b = make();
    let beyondCurb = 0;
    for (let c = 0; c < a.journeys.hi; c++) if (a.journeys.stage[c]! > Stage.Curb) beyondCurb++;
    expect(beyondCurb).toBeGreaterThan(0);
    expect(b.stateHash()).toBe(a.stateHash());
  });
});

describe('cohort save of members', () => {
  it('a version 27 style save without the new arrays loads and runs', () => {
    const a = terminalSim('V27');
    scheduleLong(a);
    for (let t = 0; t < 1500; t++) a.step();
    const data = JSON.parse(JSON.stringify(a.serialize())) as {
      version: number;
      cohorts: { arrays: Record<string, string>; passengers?: unknown };
    };
    asPre54(data);
    for (const k of ['needTick', 'waitStart', 'pax']) delete data.cohorts.arrays[k];
    delete data.cohorts.passengers;
    data.version = 27;
    data.cohorts.arrays.size = packTyped(new Uint8Array(a.journeys.hi).fill(1));
    const b = new Sim(a.seed, OPTIONS);
    b.restore(data);
    expect(b.journeys.hi).toBe(a.journeys.hi);
    for (let c = 0; c < b.journeys.hi; c++) {
      if (!b.journeys.spawned(c)) continue;
      for (let i = 0; i < 1; i++) {
        expect(b.journeys.passengers.seed[c]).toBe(memberSeedOf(b.journeys.recipeSeed[c]!, i));
      }
    }
    for (let t = 0; t < 2000; t++) b.step();
    expect(b.journeys.generated).toBe(a.journeys.generated);
  });
});
