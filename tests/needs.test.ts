import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '@data/aircraft';
import { Stage, queuePoints, unmetPoints, walkPoints, type Journeys } from '@sim/passengers/journeys';
import { memberSeedOf, writeTraits, TRAIT_COUNT } from '@sim/passengers/traits';
import { PAX_MODE, VISIT } from '@sim/passengers/passengers';
import { TICKS_PER_DAY } from '@shared/business';
import { NEED_COUNT } from '@data/schemas/needs';
import { Sim } from '@sim/sim';
import { buildTestAirport, buildTestTerminal, leaseUnit, OPTIONS, ownedSim, run } from './helpers';

const WIDE = AIRCRAFT.findIndex((a) => a.id === 'a320neo');
const SMALL = AIRCRAFT.findIndex((a) => a.id === 'atr72_600');
/** The journey flag that marks a walk begun at a visit point, as the journeys store it. */
const FLAG_AT_VISIT = 4;
const THIRST = 1;
const HUNGER = 0;
const FOOD_X = 88;
const FOOD_Y = 46;
/** Far over the threshold, so hunger outranks a shop want of at most 500 over. */
const STARVING = 5000;
/** Sets need level k of the passenger of journey c, in the passenger store. */
function setNeed(co: Journeys, c: number, k: number, level: number): void {
  co.passengers.need[c * NEED_COUNT + k] = level;
}

/** A terminal with no seating or toilet and one leased quick food unit (5 by 2 cells) in the secure hall, centered on FOOD_X, FOOD_Y. */
function foodSim(seed?: string, withFood = true, desks = { checkIn: 4, security: 2, gateDesk: 2 }, category: 'quickFood' | 'cafe' = 'quickFood'): Sim {
  const sim = ownedSim(seed);
  buildTestAirport(sim);
  expect(buildTestTerminal(sim, { ...desks, seating: 0, toilet: 0 })).toEqual([]);
  if (withFood) expect(leaseUnit(sim, FOOD_X - 2, FOOD_Y, 5, category === 'cafe' ? 1 : 2, category)).toEqual([]);
  return sim;
}

function scheduleLong(sim: Sim): void {
  const f = sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 100, 0, 6000, -1);
  expect(f).toBeGreaterThanOrEqual(0);
}

function foodCell(sim: Sim): number {
  const g = sim.business.grids[0]!;
  return (FOOD_Y - g.y0) * g.w + (FOOD_X - g.x0);
}

/** Makes every airside passenger who is not on a visit starving. Returns how many it touched. */
function starve(sim: Sim): number {
  const co = sim.journeys;
  let touched = 0;
  for (let c = 0; c < co.hi; c++) {
    if (co.stage[c] !== Stage.Airside || co.passengers.visit[c]! !== 0) continue;
    setNeed(co, c, HUNGER, STARVING);
    touched++;
  }
  return touched;
}

/** The passenger of journey c when it is away on a visit, -1 for none. */
function visitorOf(co: Journeys, c: number): number {
  return co.passengers.visit[c] !== VISIT.None ? c : -1;
}

/** Steps until a passenger is airside and not on a visit, and returns its journey. */
function airsidePassenger(sim: Sim): number {
  const co = sim.journeys;
  let c = -1;
  for (let t = 0; t < 6000 && c < 0; t++) {
    sim.step();
    for (let i = 0; i < co.hi; i++) {
      if (co.stage[i] === Stage.Airside && co.passengers.visit[i]! === 0) c = i;
    }
  }
  expect(c).toBeGreaterThanOrEqual(0);
  return c;
}

describe('needs and visits of individual passengers', () => {
  /** Runs a foodSim until a passenger is airside, makes it starve and returns its journey and the passenger, once it is on its way to the food. */
  function sendOff(sim: Sim, need = HUNGER): { c: number; q: number } {
    // The aircraft lands 4000 ticks later than usual, so the journey is still airside when the passenger comes back.
    expect(sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 4100, 0, 6000, -1)).toBeGreaterThanOrEqual(0);
    const co = sim.journeys;
    const c = airsidePassenger(sim);
    setNeed(co, c, need, STARVING);
    co.needTick[c] = sim.traffic.nowTick;
    let q = -1;
    for (let t = 0; t < 200 && q < 0; t++) {
      sim.step();
      q = visitorOf(co, c);
    }
    expect(q).toBe(c);
    expect(co.passengers.visit[q]).toBe(VISIT.ToVisit);
    expect(co.passengers.target[q]).toBe(foodCell(sim));
    return { c, q };
  }

  /** Steps until passenger q leaves the Visit state. */
  function untilVisitEnds(sim: Sim, q: number): void {
    const s = sim.journeys.passengers;
    for (let t = 0; t < 3000 && s.visit[q] !== VISIT.Visit; t++) sim.step();
    expect(s.visit[q]).toBe(VISIT.Visit);
    for (let t = 0; t < 3000 && s.visit[q] === VISIT.Visit; t++) sim.step();
    expect(s.visit[q]).not.toBe(VISIT.Visit);
  }

  it('a hungry passenger visits the quick food fixture, resets its need and carries on', () => {
    const sim = foodSim();
    const co = sim.journeys;
    const { c, q } = sendOff(sim);
    expect(co.stage[c]).toBe(Stage.Airside);
    untilVisitEnds(sim, q);
    expect(co.passengers.need[q * NEED_COUNT + HUNGER]).toBe(0);
    expect(co.day[HUNGER]).toBe(1);
    expect(co.passengers.visit[q]).toBe(VISIT.None);
    expect(co.stage[c]).toBe(Stage.Airside);
  });

  it('a thirsty passenger has a short visit at a cafe and carries on', () => {
    const sim = foodSim(undefined, true, undefined, 'cafe');
    const co = sim.journeys;
    const { c, q } = sendOff(sim, THIRST);
    untilVisitEnds(sim, q);
    expect(co.passengers.need[q * NEED_COUNT + THIRST]).toBe(0);
    expect(co.day[THIRST]).toBe(1);
    expect(co.passengers.visit[q]).toBe(VISIT.None);
    expect(co.stage[c]).toBe(Stage.Airside);
  });

  it('a passenger back from its visit carries on from the visit point and boards', () => {
    const sim = foodSim();
    const co = sim.journeys;
    const { c, q } = sendOff(sim);
    untilVisitEnds(sim, q);
    expect(co.passengers.visit[q]).toBe(VISIT.None);
    expect(co.walkToX[c]).toBe(co.passengers.toX[q]);
    expect(co.walkToY[c]).toBe(co.passengers.toY[q]);
    const boardedBefore = co.boarded;
    for (let t = 0; t < 14000 && co.stage[c] !== Stage.Free; t++) sim.step();
    expect(co.stage[c]).toBe(Stage.Free);
    expect(co.boarded).toBeGreaterThan(boardedBefore);
    expect(co.generated).toBe(co.boarded + co.missed + co.active);
  });

  it('a passenger on a visit keeps its journey airside and carries on from its visit point when it ends', () => {
    const sim = foodSim();
    const co = sim.journeys;
    const { c, q } = sendOff(sim);
    for (let t = 0; t < 6000 && co.passengers.visit[q] !== VISIT.None; t++) {
      sim.step();
      if (co.passengers.visit[q] !== VISIT.None) expect(co.stage[c]).toBe(Stage.Airside);
    }
    expect(co.passengers.visit[q]).toBe(VISIT.None);
    expect(co.walkToX[c]).toBe(co.passengers.toX[q]);
    expect(co.walkToY[c]).toBe(co.passengers.toY[q]);
    expect(co.flags[c]! & FLAG_AT_VISIT).toBe(FLAG_AT_VISIT);
  });

  it('keeps generated equal to boarded plus missed plus active with visits', () => {
    const sim = foodSim();
    scheduleLong(sim);
    const co = sim.journeys;
    let visits = 0;
    for (let t = 0; t < 6000; t++) {
      sim.step();
      if (t % 50 === 0) {
        starve(sim);
        let away = 0;
        for (let c = 0; c < co.hi; c++) if (co.stage[c] !== Stage.Free) away += co.passengers.visit[c]!;
        visits = Math.max(visits, away);
        expect(co.generated).toBe(co.boarded + co.missed + co.active);
      }
    }
    expect(visits).toBeGreaterThan(0);
    expect(co.generated).toBe(co.boarded + co.missed + co.active);
  });

  it('is deterministic over 2000 ticks with forced hunger, and a save mid run keeps the hash', () => {
    const make = (): Sim => {
      const sim = foodSim('NEEDS2');
      scheduleLong(sim);
      return sim;
    };
    const runTo = (sim: Sim, from: number, to: number): boolean => {
      let seen = false;
      for (let t = from; t < to; t++) {
        sim.step();
        if (t % 50 === 0) starve(sim);
        for (let q = 0; q < sim.journeys.passengers.hi && !seen; q++) seen = sim.journeys.passengers.visit[q] !== VISIT.None;
      }
      return seen;
    };
    const a = make();
    const b = make();
    expect(runTo(a, 0, 2000)).toBe(true);
    expect(runTo(b, 0, 1000) || runTo(b, 1000, 2000)).toBe(true);
    expect(b.stateHash()).toBe(a.stateHash());
    const c = new Sim(a.seed, OPTIONS);
    c.restore(JSON.parse(JSON.stringify(a.serialize())));
    expect(c.stateHash()).toBe(a.stateHash());
    runTo(a, 2000, 3000);
    runTo(c, 2000, 3000);
    expect(c.stateHash()).toBe(a.stateHash());
  });
});

const TOILET_NEED = 2;

/** A terminal with two toilets in the secure hall. */
function toiletSim(seed?: string): Sim {
  const sim = ownedSim(seed);
  buildTestAirport(sim);
  expect(buildTestTerminal(sim, { checkIn: 4, security: 2, gateDesk: 2, toilet: 2 })).toEqual([]);
  scheduleLong(sim);
  return sim;
}

/** Steps until an airside passenger queues at a toilet node. Returns the passenger. */
function queueAtToilet(sim: Sim): number {
  const co = sim.journeys;
  const c = airsidePassenger(sim);
  setNeed(co, c, TOILET_NEED, STARVING);
  co.needTick[c] = sim.traffic.nowTick;
  const q = c;
  for (let t = 0; t < 600 && co.passengers.visit[q] !== VISIT.Queue; t++) sim.step();
  expect(co.passengers.visit[q]).toBe(VISIT.Queue);
  return q;
}

describe('toilet visits', () => {
  it('a passenger who needs the toilet queues at a toilet node, is served and starts the need over', () => {
    const sim = toiletSim();
    const s = sim.journeys.passengers;
    const q = queueAtToilet(sim);
    expect(s.waitStart[q]).toBeGreaterThanOrEqual(0);
    expect(s.node[q]).toBeGreaterThanOrEqual(0);
    const t0 = sim.business.serviceTable(sim.business.grids[0]!.id)!;
    let entries = 0;
    for (let k = 0; k < t0.count; k++) {
      for (let i = 0; i < t0.qCount[k]!; i++) if (t0.qPax[k * t0.slots + ((t0.qHead[k]! + i) % t0.slots)] === sim.journeys.paxBase + q) entries++;
      if (t0.serving[k] === sim.journeys.paxBase + q) entries++;
    }
    expect(entries).toBe(1);
    for (let t = 0; t < 1000 && s.visit[q] === VISIT.Queue; t++) sim.step();
    expect(s.visit[q]).not.toBe(VISIT.Queue);
    expect(s.need[q * NEED_COUNT + TOILET_NEED]).toBe(0);
    expect(sim.journeys.day[TOILET_NEED]).toBe(1);
  });

  it('erasing the toilets with a passenger queued keeps the books', () => {
    const sim = toiletSim();
    const co = sim.journeys;
    const q = queueAtToilet(sim);
    const g = sim.business.grids[0]!;
    expect(run(sim, { type: 'terminalBuild', building: g.id, ox: g.ox, oy: g.oy, headingDeg: g.headingDeg, edit: { op: 'erase', x0: 84, y0: 40, x1: 86, y1: 41, variant: 0 } })).toEqual([]);
    for (let t = 0; t < 10; t++) sim.step();
    expect(co.passengers.visit[q]).not.toBe(VISIT.Queue);
    for (let t = 0; t < 6000; t++) {
      sim.step();
      if (t % 50 === 0) expect(co.generated).toBe(co.boarded + co.missed + co.active);
    }
    expect(co.generated).toBe(co.boarded + co.missed + co.active);
  });

  it('a save taken while queued at a toilet restores to the same hash', () => {
    const a = toiletSim();
    queueAtToilet(a);
    const b = new Sim(a.seed, OPTIONS);
    b.restore(JSON.parse(JSON.stringify(a.serialize())));
    expect(b.stateHash()).toBe(a.stateHash());
    for (let t = 0; t < 1000; t++) {
      a.step();
      b.step();
    }
    expect(b.stateHash()).toBe(a.stateHash());
  });

  it('a passenger still queued at a toilet when its flight pushes back is let go once the queue ends', () => {
    const sim = toiletSim();
    const co = sim.journeys;
    const s = co.passengers;
    const q = queueAtToilet(sim);
    const c = q;
    co.onPushback(co.flight[c]!);
    expect(co.generated).toBe(co.boarded + co.missed + co.active);
    expect(co.stage[c]).toBe(Stage.Missed);
    expect(s.visit[q]).toBe(VISIT.Orphan);
    // The slot stays out of the free list while the orphan waits in the queue.
    const other = co.alloc();
    expect(other).not.toBe(c);
    co.free(other);
    for (let t = 0; t < 1000 && s.mode[q] !== PAX_MODE.Free; t++) sim.step();
    expect(s.mode[q]).toBe(PAX_MODE.Free);
    expect(co.stage[c]).toBe(Stage.Free);
  });
});

/** Day counter indexes, as the journeys store lays them out. */
const DAY_SAT_SUM = 6;
const DAY_SAT_COUNT = 7;
const DAY_PEN_UNMET = 10;
const DAY_PEN_MISSED = 11;

describe('passenger satisfaction', () => {
  it('queue, walk and unmet need points are hand computed', () => {
    // 15 game minutes is 750 ticks, 900 s, 300 s over a patience of 600 s: 5 minutes at one point each.
    expect(queuePoints(750, 600)).toBeCloseTo(5, 9);
    expect(queuePoints(100, 600)).toBe(0);
    expect(walkPoints(400)).toBeCloseTo(2, 9);
    expect(walkPoints(250)).toBe(0);
    // Hunger falls due after 3 game hours at factor 1, so two hours over is 2000 / 3 levels over: 20 points.
    expect(unmetPoints(1000 + 2000 / 3, 0, 1)).toBeCloseTo(20, 9);
    expect(unmetPoints(900, 0, 1)).toBe(0);
  });

  /** A sim stepped once, so that its journeys exist at the curb, and the first journey. */
  function firstCohort(): { sim: Sim; c: number } {
    const sim = foodSim();
    scheduleLong(sim);
    sim.step();
    expect(sim.journeys.hi).toBeGreaterThan(0);
    expect(sim.journeys.spawn(0)).toBe(true);
    return { sim, c: 0 };
  }

  it('a passenger two game hours over its hunger threshold loses 20 points at boarding', () => {
    const { sim, c } = firstCohort();
    const co = sim.journeys;
    const traits = new Float64Array(TRAIT_COUNT);
    writeTraits(memberSeedOf(co.recipeSeed[c]!, 0), co.profile[c]!, traits);
    setNeed(co, c, HUNGER, Math.round(1000 + (2000 * traits[HUNGER]!) / 3));
    // A need tick far ahead means no growth is added before the rating.
    co.needTick[c] = 2 ** 30;
    co.rollUp(c, false);
    expect(co.passengers.sat[c]).toBe(80);
    expect(co.day[DAY_PEN_UNMET]).toBe(20);
    expect(co.day[DAY_SAT_COUNT]).toBe(1);
  });

  it('a missed flight costs 40 points per passenger', () => {
    const { sim, c } = firstCohort();
    const co = sim.journeys;
    co.needTick[c] = 2 ** 30;
    co.rollUp(c, true);
    expect(co.passengers.sat[c]).toBe(60);
    expect(co.day[DAY_PEN_MISSED]).toBe(40 * 1);
    expect(co.satisfaction[c]).toBe(60);
  });

  it('the ring drops the first day at the 31st close', () => {
    const co = foodSim().journeys;
    co.day[DAY_SAT_SUM] = 100;
    co.day[DAY_SAT_COUNT] = 1;
    expect(co.closeDay()).toBe(100);
    let mean = 0;
    for (let d = 0; d < 29; d++) {
      co.day[DAY_SAT_SUM] = 50;
      co.day[DAY_SAT_COUNT] = 1;
      mean = co.closeDay();
    }
    expect(mean).toBeGreaterThan(50);
    co.day[DAY_SAT_SUM] = 50;
    co.day[DAY_SAT_COUNT] = 1;
    expect(co.closeDay()).toBe(50);
    expect(co.lastDay[DAY_SAT_SUM]).toBe(50);
    expect(co.day[DAY_SAT_SUM]).toBe(0);
  });

  /** Runs one flight with the starving passengers forced every 50 ticks, then closes the day. */
  function dayWithFood(withFood: boolean): Sim {
    const sim = foodSim('PART-B', withFood, { checkIn: 16, security: 3, gateDesk: 4 });
    expect(sim.traffic.scheduleArrival(SMALL, sim.traffic.nowTick + 100, 0, 12000, -1)).toBeGreaterThanOrEqual(0);
    const co = sim.journeys;
    // Each passenger is made hungry once, the first time it is airside.
    const forced = new Set<number>();
    for (let t = 0; t < 16000; t++) {
      sim.step();
      for (let c = 0; c < co.hi; c++) {
        if (co.stage[c] !== Stage.Airside || co.passengers.visit[c]! !== 0 || forced.has(co.recipeSeed[c]!)) continue;
        forced.add(co.recipeSeed[c]!);
        setNeed(co, c, HUNGER, STARVING);
        co.needTick[c] = sim.traffic.nowTick;
      }
    }
    expect(forced.size).toBeGreaterThan(0);
    expect(sim.journeys.active).toBe(0);
    expect(sim.journeys.boarded).toBeGreaterThan(0);
    const close = sim.business as unknown as { dailyClose(tick: number): void };
    close.dailyClose(sim.tick + TICKS_PER_DAY);
    return sim;
  }

  it('with a quick food fixture the rated satisfaction, the rating input and the pax score are higher', () => {
    const fed = dayWithFood(true);
    const hungry = dayWithFood(false);
    expect(fed.journeys.lastDay[DAY_PEN_UNMET]).toBeLessThan(hungry.journeys.lastDay[DAY_PEN_UNMET]!);
    const mean = (sim: Sim): number => sim.journeys.lastDay[DAY_SAT_SUM]! / sim.journeys.lastDay[DAY_SAT_COUNT]!;
    expect(mean(fed)).toBeGreaterThan(mean(hungry));
    expect(fed.business.satisfaction).toBeGreaterThan(hungry.business.satisfaction);
    expect(fed.business.paxScore).toBeGreaterThan(hungry.business.paxScore);
  });

  it('a save restores the counters and the ring to the same hash', () => {
    const a = dayWithFood(true);
    const b = new Sim(a.seed, OPTIONS);
    b.restore(JSON.parse(JSON.stringify(a.serialize())));
    expect(b.stateHash()).toBe(a.stateHash());
  });
});

describe('restore keeps the journey clock', () => {
  it('a pushback in the first tick after a restore rates the same as in the uninterrupted run', () => {
    const a = foodSim('RESTORE-CLOCK');
    scheduleLong(a);
    for (let t = 0; t < 1500; t++) a.step();
    const b = new Sim(a.seed, OPTIONS);
    b.restore(JSON.parse(JSON.stringify(a.serialize())));
    expect(b.stateHash()).toBe(a.stateHash());
    expect(a.journeys.active).toBeGreaterThan(0);
    // The flight leaves while its passengers are still inside, which brings their needs up to date and rates them.
    a.journeys.onPushback(0);
    b.journeys.onPushback(0);
    expect(b.stateHash()).toBe(a.stateHash());
    for (let t = 0; t < 500; t++) {
      a.step();
      b.step();
    }
    expect(b.stateHash()).toBe(a.stateHash());
    expect(a.journeys.day[DAY_SAT_COUNT]).toBeGreaterThan(0);
  });
});
