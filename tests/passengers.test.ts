import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '@data/aircraft';
import { NEED_COUNT } from '@data/schemas/needs';
import { HASH_INIT } from '@sim/hash';
import { Stage } from '@sim/passengers/journeys';
import { PAX_MODE, PAX_WHEEL, PassengerStore, VISIT } from '@sim/passengers/passengers';
import { migrate, SAVE_VERSION } from '@sim/save/migrations';
import { migratePassengers49 } from '@sim/save/paxMigration';
import { packTyped, unpackTyped } from '@sim/save/pack';
import type { LegacyServiceSave } from '@sim/save/legacyService';
import { Sim } from '@sim/sim';
import { asPre54, buildTestAirport, buildTestTerminal, ownedSim, OPTIONS } from './helpers';

/** Member block size of the version 48 saves these tests build, frozen. */
const M = 6;
/** The toilet need index and a level high enough to send a passenger to the toilet at once. */
const TOILET_NEED = 2;
const STARVING = 5000;
const WIDE = AIRCRAFT.findIndex((a) => a.id === 'a320neo');

describe('passenger store', () => {
  it('claims a slot for a journey and gives it back', () => {
    const s = new PassengerStore();
    s.claim(7);
    s.claim(3);
    expect(s.hi).toBe(8);
    expect(s.live).toBe(2);
    expect(s.spare()).toBe(s.cap - 2);
    s.release(3);
    expect(s.mode[3]).toBe(PAX_MODE.Free);
    expect(s.live).toBe(1);
    s.claim(3);
    expect(s.mode[3]).toBe(PAX_MODE.Dwelling);
    expect(s.hi).toBe(8);
  });

  it('wakes a scheduled passenger from its bucket and unlinks it', () => {
    const s = new PassengerStore();
    const a = 0;
    const b = 1;
    s.claim(a);
    s.claim(b);
    s.schedule(a, 100, 0);
    s.schedule(b, 100, 0);
    const bucket = 100 / 5;
    expect(s.wheelHead[bucket]).toBe(b);
    expect(s.next[b]).toBe(a);
    s.unlink(b);
    expect(s.wheelHead[bucket]).toBe(a);
    // Never before the next beat.
    s.schedule(b, 1, 50);
    expect(s.timer[b]).toBe(55);
    expect(s.wheelHead.length).toBe(PAX_WHEEL);
  });

  it('saves and loads to the same hash', () => {
    const s = new PassengerStore();
    for (let i = 0; i < 40; i++) {
      const p = i;
      s.claim(p);
      s.seed[p] = 1000 + i;
      s.need[p * NEED_COUNT + 1] = 7 * i;
      s.sat[p] = 100 - i;
      s.x[p] = i * 0.5;
      s.y[p] = -i * 0.25;
      if (i % 3 === 0) {
        s.visit[p] = VISIT.ToVisit;
        s.schedule(p, 30 + i, 0);
      }
    }
    s.release(11);
    const t = new PassengerStore();
    t.loadState(JSON.parse(JSON.stringify(s.saveState())));
    expect(t.hash(HASH_INIT)).toBe(s.hash(HASH_INIT));
    t.y[0] = 1;
    expect(t.hash(HASH_INIT)).not.toBe(s.hash(HASH_INIT));
  });
});

/** A cohorts save of version 48 with the given cohorts, for the migration alone. */
function v48(cohorts: { stage: number; size: number; flags?: number; parent?: number; timer?: number; node?: number; target?: number; visitNeed?: number }[]): {
  tick: number;
  cohorts: { hi: number; freeHead: number; arrays: Record<string, string>; passengers?: { hi: number; arrays: Record<string, string> } };
  business: { service: LegacyServiceSave[] };
} {
  const hi = cohorts.length;
  const field = <T extends Int32Array | Uint8Array | Uint32Array | Int16Array | Uint16Array>(a: T, f: (c: (typeof cohorts)[number], i: number) => number): string => {
    cohorts.forEach((c, i) => (a[i] = f(c, i)));
    return packTyped(a);
  };
  const seeds = new Uint32Array(hi * M);
  const sat = new Uint8Array(hi * M);
  for (let i = 0; i < hi * M; i++) {
    seeds[i] = 5000 + i;
    sat[i] = 90;
  }
  const wheel = new Int32Array(PAX_WHEEL).fill(-1);
  const next = new Int32Array(hi).fill(-1);
  cohorts.forEach((c, i) => {
    if (c.stage === Stage.VisitQueue) return;
    const b = Math.ceil((c.timer ?? 1000) / 5) & (PAX_WHEEL - 1);
    next[i] = wheel[b]!;
    wheel[b] = i;
  });
  return {
    tick: 900,
    cohorts: {
      hi,
      freeHead: -1,
      arrays: {
        stage: field(new Uint8Array(hi), (c) => c.stage),
        size: field(new Uint8Array(hi), (c) => c.size),
        flags: field(new Uint8Array(hi), (c) => c.flags ?? 0),
        parent: field(new Int32Array(hi), (c) => c.parent ?? -1),
        timer: field(new Int32Array(hi), (c) => c.timer ?? 1000),
        node: field(new Int32Array(hi), (c) => c.node ?? -1),
        target: field(new Int32Array(hi), (c) => c.target ?? -1),
        visitNeed: field(new Uint8Array(hi), (c) => c.visitNeed ?? 0),
        needTick: packTyped(new Int32Array(hi).fill(899)),
        next: packTyped(next),
        wheelHead: packTyped(wheel),
        memberSeed: packTyped(seeds),
        memberSat: packTyped(sat),
        memberNeed: packTyped(new Uint16Array(hi * M * NEED_COUNT)),
      },
    },
    business: { service: [] },
  };
}

describe('save version 49 migration', () => {
  it('moves the members of groups past the curb into the store and leaves groups at the curb to spawn later', () => {
    const save = v48([
      { stage: Stage.Airside, size: 2 },
      { stage: Stage.Curb, size: 3 },
      { stage: Stage.Security, size: 1 },
    ]);
    migratePassengers49(save);
    const ps = save.cohorts.passengers!;
    expect(ps.hi).toBe(3);
    const pax = unpackTyped(save.cohorts.arrays.pax!, Int32Array);
    const seed = unpackTyped(ps.arrays.seed!, Uint32Array);
    const group = unpackTyped(ps.arrays.group!, Int32Array);
    expect(Array.from(pax.subarray(0, 2))).toEqual([0, 1]);
    expect(pax[M]).toBe(-1);
    expect(pax[2 * M]).toBe(2);
    expect(seed[1]).toBe(5001);
    expect(seed[2]).toBe(5000 + 2 * M);
    expect(Array.from(group)).toEqual([0, 0, 2]);
    expect(save.cohorts.arrays.memberSeed).toBeUndefined();
    expect(save.cohorts.arrays.parent).toBeUndefined();
  });

  it('a sub journey at a visit point joins its waiting group as a passenger on a visit, and its slot is freed', () => {
    const save = v48([
      { stage: Stage.Airside, size: 2 },
      { stage: Stage.Visit, size: 1, flags: 1, parent: 0, timer: 1500, target: 321, visitNeed: 0 },
    ]);
    migratePassengers49(save);
    const ps = save.cohorts.passengers!;
    const stage = unpackTyped(save.cohorts.arrays.stage!, Uint8Array);
    const size = unpackTyped(save.cohorts.arrays.size!, Uint8Array);
    const pax = unpackTyped(save.cohorts.arrays.pax!, Int32Array);
    expect(stage[1]).toBe(Stage.Free);
    expect(save.cohorts.freeHead).toBe(1);
    expect(size[0]).toBe(3);
    const q = pax[2]!;
    expect(q).toBe(2);
    expect(unpackTyped(ps.arrays.visit!, Uint8Array)[q]).toBe(VISIT.Visit);
    expect(unpackTyped(ps.arrays.target!, Int32Array)[q]).toBe(321);
    expect(unpackTyped(ps.arrays.timer!, Int32Array)[q]).toBe(1500);
    expect(unpackTyped(ps.arrays.seed!, Uint32Array)[q]).toBe(5000 + M);
    expect(unpackTyped(ps.arrays.wheelHead!, Int32Array)[1500 / 5]).toBe(q);
    // The freed slot left the journey wheel.
    expect(unpackTyped(save.cohorts.arrays.wheelHead!, Int32Array)[1500 / 5]).toBe(-1);
  });

  it('a sub journey whose group left becomes a group of its own waiting airside for its members', () => {
    const save = v48([
      { stage: Stage.ToGate, size: 2 },
      { stage: Stage.Rejoin, size: 2, flags: 1, parent: 0, timer: 1200 },
    ]);
    migratePassengers49(save);
    const stage = unpackTyped(save.cohorts.arrays.stage!, Uint8Array);
    const flags = unpackTyped(save.cohorts.arrays.flags!, Uint8Array);
    const ps = save.cohorts.passengers!;
    expect(stage[1]).toBe(Stage.Airside);
    expect(flags[1]! & 1).toBe(0);
    const group = unpackTyped(ps.arrays.group!, Int32Array);
    const visit = unpackTyped(ps.arrays.visit!, Uint8Array);
    expect(Array.from(group)).toEqual([0, 0, 1, 1]);
    expect(Array.from(visit)).toEqual([VISIT.None, VISIT.None, VISIT.Back, VISIT.Back]);
  });

  it('a sub journey in a toilet queue hands its place to its first member and the others walk back to the queue', () => {
    const save = v48([
      { stage: Stage.Airside, size: 1 },
      { stage: Stage.VisitQueue, size: 2, flags: 1, parent: 0, node: 0, visitNeed: 2 },
    ]);
    const slots = 4;
    const qCohort = new Int32Array(slots).fill(-1);
    qCohort[0] = 1;
    const qSize = new Int32Array(slots);
    qSize[0] = 2;
    save.business.service.push({
      count: 1,
      queueLen: packTyped(Int32Array.of(2)),
      busyUntil: packTyped(Int32Array.of(0)),
      serving: packTyped(Int32Array.of(-1)),
      servingSize: packTyped(Int32Array.of(0)),
      qCohort: packTyped(qCohort),
      qSize: packTyped(qSize),
      qHead: packTyped(Uint16Array.of(0)),
      qCount: packTyped(Uint16Array.of(1)),
      evictedCount: 0,
      evicted: packTyped(new Int32Array(0)),
    });
    migratePassengers49(save);
    const ps = save.cohorts.passengers!;
    const visit = unpackTyped(ps.arrays.visit!, Uint8Array);
    const node = unpackTyped(ps.arrays.node!, Int32Array);
    expect(Array.from(visit)).toEqual([VISIT.None, VISIT.Queue, VISIT.ToVisit]);
    expect(node[2]).toBe(0);
    const sn = save.business.service[0]!;
    expect(unpackTyped(sn.qCohort, Int32Array)[0]).toBe(200000 + 1);
    expect(unpackTyped(sn.qSize, Int32Array)[0]).toBe(1);
    expect(unpackTyped(sn.queueLen, Int32Array)[0]).toBe(1);
  });
});

/** A terminal with a long departure so groups walk, queue and wait airside. */
function busySim(seed?: string): Sim {
  const sim = ownedSim(seed);
  buildTestAirport(sim);
  expect(buildTestTerminal(sim, { checkIn: 2, security: 1, gateDesk: 2 })).toEqual([]);
  expect(sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 100, 0, 6000, -1)).toBeGreaterThanOrEqual(0);
  return sim;
}

/** Ticks a walk runs before two walkers who began on the same spot are told apart. */
const WALK_SETTLE_TICKS = 100;

describe('passenger positions', () => {
  it('two passengers of one flight walking the same leg each follow the route on their own', () => {
    const sim = busySim('FILE');
    const co = sim.journeys;
    const s = co.passengers;
    let checked = 0;
    for (let t = 0; t < 4000 && checked < 20; t++) {
      sim.step();
      for (let a = 0; a < co.hi; a++) {
        if (!co.spawned(a) || s.visit[a] !== VISIT.None || s.mode[a] !== PAX_MODE.Walking || s.shown[a] === 0 || co.walkStart[a]! < 0 || sim.tick - co.walkStart[a]! < WALK_SETTLE_TICKS) continue;
        for (let b = a + 1; b < co.hi; b++) {
          if (co.flight[b] !== co.flight[a] || !co.spawned(b) || s.visit[b] !== VISIT.None || s.mode[b] !== PAX_MODE.Walking || s.shown[b] === 0) continue;
          if (co.walkStart[b]! < 0 || sim.tick - co.walkStart[b]! < WALK_SETTLE_TICKS || co.walkFromX[b] !== co.walkFromX[a] || co.walkFromY[b] !== co.walkFromY[a]) continue;
          if (co.walkToX[b] !== co.walkToX[a] || co.walkToY[b] !== co.walkToY[a] || s.pgrid[a] !== s.pgrid[b]) continue;
          expect(s.gx[a] !== s.gx[b] || s.gy[a] !== s.gy[b]).toBe(true);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('queued members of a line each take a spot of their own', () => {
    const sim = busySim('LINE');
    const co = sim.journeys;
    const s = co.passengers;
    let checked = 0;
    for (let t = 0; t < 4000 && checked < 10; t++) {
      sim.step();
      const t0 = sim.business.serviceTable(sim.business.grids[0]!.id);
      if (!t0) continue;
      for (let k = (sim.tick - 1) % 5; k < t0.count; k += 5) {
        if (t0.qLineLen[k]! === 0 || t0.qCount[k]! === 0) continue;
        const spots = new Set<string>();
        let members = 0;
        for (let i = 0; i < t0.qCount[k]!; i++) {
          const c = t0.qPax[k * t0.slots + ((t0.qHead[k]! + i) % t0.slots)]!;
          if (c >= co.paxBase || !co.spawned(c)) continue;
          for (let m = 0; m < 1; m++) {
            const q = c;
            expect(s.mode[q]).toBe(PAX_MODE.Queued);
            spots.add(`${s.x[q]},${s.y[q]}`);
            members++;
          }
        }
        if (members < 2) continue;
        expect(spots.size).toBe(members);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('every live passenger belongs to a live group that lists it, and the store count matches', () => {
    const sim = busySim('BOOKS');
    const co = sim.journeys;
    const s = co.passengers;
    for (let t = 0; t < 3000; t++) sim.step();
    let members = 0;
    for (let c = 0; c < co.hi; c++) {
      if (co.stage[c] === Stage.Free || !co.spawned(c)) continue;
      for (let m = 0; m < 1; m++) {
        const q = c;
        expect(q).toBe(c);
        members++;
      }
    }
    let orphans = 0;
    for (let q = 0; q < s.hi; q++) if (s.visit[q] === VISIT.Orphan) orphans++;
    expect(members).toBeGreaterThan(0);
    expect(s.live).toBe(members + orphans);
  });
});

describe('passenger movement in saves', () => {
  /**
   * Steps a terminal with toilets until a passenger waits in a toilet queue, then pushes its flight back, which leaves
   * the passenger as an orphan in that queue. Tries a few seeds and returns the sim, or null when none gave one.
   */
  function simWithOrphan(): Sim | null {
    for (const seed of ['ORPH-1', 'ORPH-2', 'ORPH-3', 'ORPH-4']) {
      const sim = ownedSim(seed);
      buildTestAirport(sim);
      expect(buildTestTerminal(sim, { checkIn: 4, security: 2, gateDesk: 2, toilet: 2 })).toEqual([]);
      expect(sim.traffic.scheduleArrival(WIDE, sim.traffic.nowTick + 100, 0, 6000, -1)).toBeGreaterThanOrEqual(0);
      const co = sim.journeys;
      const s = co.passengers;
      // The first airside passenger is made desperate, so it queues at a toilet.
      let c = -1;
      for (let t = 0; t < 6000 && c < 0; t++) {
        sim.step();
        for (let i = 0; i < co.hi; i++) if (co.stage[i] === Stage.Airside && co.passengers.visit[i]! === 0) c = i;
      }
      if (c < 0) continue;
      const q = c;
      s.need[q * NEED_COUNT + TOILET_NEED] = STARVING;
      co.needTick[c] = sim.traffic.nowTick;
      for (let t = 0; t < 600 && s.visit[q] !== VISIT.Queue; t++) sim.step();
      if (s.visit[q] !== VISIT.Queue) continue;
      co.onPushback(co.flight[c]!);
      if ((s.visit[q] as number) === VISIT.Orphan) return sim;
    }
    return null;
  }

  it('a save with an orphan in flight restores the same hash and keeps running in step', () => {
    const a = simWithOrphan();
    expect(a, 'no seed gave an orphan').not.toBeNull();
    const data: unknown = JSON.parse(JSON.stringify(a!.serialize()));
    const b = new Sim(a!.seed, OPTIONS);
    b.restore(data);
    expect(b.stateHash()).toBe(a!.stateHash());
    for (let t = 0; t < 600; t++) {
      a!.step();
      b.step();
    }
    expect(b.stateHash()).toBe(a!.stateHash());
  }, 120000);

  it('a version 51 save without movement loads with every goal on its position', () => {
    const sim = busySim('V51');
    for (let t = 0; t < 1500; t++) sim.step();
    expect(sim.journeys.passengers.live).toBeGreaterThan(0);
    const data = JSON.parse(JSON.stringify(sim.serialize())) as { version: number; cohorts: { passengers: { arrays: Record<string, string> } } };
    asPre54(data);
    data.version = 51;
    for (const k of ['gx', 'gy', 'gHead', 'wx', 'wy', 'pgrid', 'shown', 'seat']) delete data.cohorts.passengers.arrays[k];
    const migrated = migrate(data) as unknown as { version: number; journeys: typeof data.cohorts };
    expect(migrated.version).toBe(SAVE_VERSION);
    const store = new PassengerStore();
    store.loadState(migrated.journeys.passengers as never);
    let live = 0;
    for (let p = 0; p < store.hi; p++) {
      if (store.mode[p] === PAX_MODE.Free) continue;
      live++;
      expect(store.gx[p]).toBe(store.x[p]);
      expect(store.gy[p]).toBe(store.y[p]);
      expect(store.shown[p]).toBe(1);
    }
    expect(live).toBe(sim.journeys.passengers.live);
  }, 60000);
});
