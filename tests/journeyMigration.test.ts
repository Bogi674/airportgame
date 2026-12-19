import { describe, expect, it } from 'vitest';
import { PROFILES } from '@data/index';
import { Stage } from '@sim/passengers/journeys';
import { PAX_MODE, VISIT } from '@sim/passengers/passengers';
import { migrateJourneys54 } from '@sim/save/journeyMigration';
import { packTyped, unpackTyped } from '@sim/save/pack';
import { serviceLoad } from '@sim/terminal/serviceNodes';
import type { LegacyServiceSave } from '@sim/save/legacyService';
import { buildTestAirport, buildTestTerminal, ownedSim } from './helpers';

/** Member block and queue ring size of the version 53 layout, frozen. */
const OLD_M = 6;
const OLD_SLOTS = 32;
const OLD_PAX_BASE = 200000;
const CAP = PROFILES.passengers.capacity;

interface V53 {
  cohorts: {
    hi: number;
    freeHead: number;
    missed: number;
    active: number;
    arrays: Record<string, string>;
    passengers: { hi: number; live: number; freeHead: number; arrays: Record<string, string> };
  };
  business: { service: LegacyServiceSave[] };
}

/**
 * A hand made version 53 save: cohort 0 airside with 3 spawned members (passengers 0 to 2), cohort 1 at a check in queue
 * with 2 spawned members (3 and 4), journey 2 at the curb with 4 members not spawned, and an orphan at passenger slot 11.
 * Table node 0 queues journey 1 then the orphan in a ring whose head sits at the wrap; node 1 serves journey 0.
 */
function v53(nodes: number): V53 {
  const hi = 3;
  const col = <T extends Uint8Array | Uint16Array | Int16Array | Int32Array | Uint32Array>(a: T, v: number[]): string => {
    a.set(v);
    return packTyped(a);
  };
  const pax = new Int32Array(hi * OLD_M).fill(-1);
  pax.set([0, 1, 2], 0);
  pax.set([3, 4], OLD_M);
  const psHi = 12;
  const group = new Int32Array(psHi).fill(-1);
  group.set([0, 0, 0, 1, 1]);
  const member = new Uint8Array(psHi);
  member.set([0, 1, 2, 0, 1]);
  const mode = new Uint8Array(psHi);
  mode.fill(PAX_MODE.Dwelling, 0, 5);
  mode[3] = PAX_MODE.Queued;
  mode[4] = PAX_MODE.Queued;
  mode[11] = PAX_MODE.Queued;
  const visit = new Uint8Array(psHi);
  visit[11] = VISIT.Orphan;
  const target = new Int32Array(psHi).fill(-1);
  target[11] = 0;
  const seed = new Uint32Array(psHi).fill(77);
  const sat = new Uint8Array(psHi).fill(90);
  const wheel = new Int32Array(4096).fill(-1);
  const service = (): LegacyServiceSave => {
    const qCohort = new Int32Array(nodes * OLD_SLOTS);
    const qSize = new Int32Array(nodes * OLD_SLOTS);
    qCohort[OLD_SLOTS - 1] = 1;
    qSize[OLD_SLOTS - 1] = 2;
    qCohort[0] = OLD_PAX_BASE + 11;
    qSize[0] = 1;
    const serving = new Int32Array(nodes).fill(-1);
    serving[1] = 0;
    const servingSize = new Int32Array(nodes);
    servingSize[1] = 3;
    const qHead = new Uint16Array(nodes);
    qHead[0] = OLD_SLOTS - 1;
    const qCount = new Uint16Array(nodes);
    qCount[0] = 2;
    const queueLen = new Int32Array(nodes);
    queueLen[0] = 3;
    return {
      count: nodes,
      queueLen: packTyped(queueLen),
      busyUntil: packTyped(new Int32Array(nodes)),
      serving: packTyped(serving),
      servingSize: packTyped(servingSize),
      qCohort: packTyped(qCohort),
      qSize: packTyped(qSize),
      qHead: packTyped(qHead),
      qCount: packTyped(qCount),
      evictedCount: 0,
      evicted: packTyped(new Int32Array(0)),
    };
  };
  return {
    cohorts: {
      hi,
      freeHead: -1,
      missed: 0,
      active: 9,
      arrays: {
        size: col(new Uint8Array(hi), [3, 2, 4]),
        stage: col(new Uint8Array(hi), [Stage.Airside, Stage.CheckIn, Stage.Curb]),
        timer: col(new Int32Array(hi), [1000, 1500, 2000]),
        bags: col(new Uint8Array(hi), [5, 3, 7]),
        spendBudget: col(new Uint16Array(hi), [10, 7, 9]),
        recipeSeed: col(new Uint32Array(hi), [100, 200, 300]),
        satisfaction: col(new Uint8Array(hi), [80, 70, 100]),
        flags: col(new Uint8Array(hi), [0, 0, 0]),
        building: col(new Uint8Array(hi), [0, 0, 0]),
        flight: col(new Int16Array(hi), [0, 0, 0]),
        flActive: packTyped(Int32Array.of(9)),
        pax: packTyped(pax),
        next: packTyped(new Int32Array(hi).fill(-1)),
        wheelHead: packTyped(wheel),
        dwellMask: packTyped(new Uint8Array(hi)),
      },
      passengers: {
        hi: psHi,
        live: 6,
        freeHead: -1,
        arrays: {
          group: packTyped(group), member: packTyped(member), mode: packTyped(mode), visit: packTyped(visit),
          target: packTyped(target), seed: packTyped(seed), sat: packTyped(sat),
        },
      },
    },
    business: { service: [service()] },
  };
}

describe('journey migration to version 54', () => {
  it('turns every member into a journey with the old stage and rebuilds the free list and the wheel', () => {
    const save = v53(2);
    migrateJourneys54(save);
    const co = save.cohorts;
    expect(co.hi).toBe(12);
    const stage = unpackTyped(co.arrays.stage!, Uint8Array);
    const live = [0, 1, 2, 3, 4, 5, 6, 7, 8, 11];
    expect(live.filter((s) => stage[s] !== Stage.Free)).toEqual(live);
    expect(Array.from(stage.subarray(0, 5))).toEqual([Stage.Airside, Stage.Airside, Stage.Airside, Stage.CheckIn, Stage.CheckIn]);
    expect(Array.from(stage.subarray(5, 9))).toEqual([Stage.Curb, Stage.Curb, Stage.Curb, Stage.Curb]);
    expect(stage[11]).toBe(Stage.Missed);
    const bags = unpackTyped(co.arrays.bags!, Uint8Array);
    let total = 0;
    for (const s of live) total += bags[s]!;
    expect(total).toBe(5 + 3 + 7);
    expect(Array.from(bags.subarray(0, 3))).toEqual([2, 2, 1]);
    const recipe = unpackTyped(co.arrays.recipeSeed!, Uint32Array);
    expect(Array.from(recipe.subarray(5, 9))).toEqual([300, 301, 302, 303]);
    expect(unpackTyped(co.arrays.satisfaction!, Uint8Array)[11]).toBe(90);
    expect(unpackTyped(co.arrays.satisfaction!, Uint8Array)[5]).toBe(100);
    // Free list: slots 9 and 10 in ascending order.
    expect(co.freeHead).toBe(9);
    const next = unpackTyped(co.arrays.next!, Int32Array);
    expect(next[9]).toBe(10);
    expect(next[10]).toBe(-1);
    // Wheel: airside journeys in bucket 200 (last pushed first), unspawned curb journeys in bucket 400.
    const wheel = unpackTyped(co.arrays.wheelHead!, Int32Array);
    expect(wheel[200]).toBe(2);
    expect(next[2]).toBe(1);
    expect(next[1]).toBe(0);
    expect(wheel[400]).toBe(8);
    expect(wheel[300]).toBe(-1);
    const onWheel = new Set<number>();
    for (const head of wheel) for (let c = head; c >= 0; c = next[c]!) onWheel.add(c);
    expect(Array.from(onWheel).sort((a, b) => a - b)).toEqual([0, 1, 2, 5, 6, 7, 8]);
    for (const k of ['size', 'pax', 'dwellMask']) expect(co.arrays[k]).toBeUndefined();
    const ps = co.passengers;
    expect(ps.hi).toBe(12);
    expect(ps.arrays.group).toBeUndefined();
    expect(ps.arrays.member).toBeUndefined();
    expect(ps.freeHead).toBeUndefined();
    expect(unpackTyped(ps.arrays.target!, Int32Array)[11]).toBe(-1);
    expect(unpackTyped(co.arrays.building!, Uint8Array)[11]).toBe(0);
  });

  it('expands the queue entries to one slot per passenger, in order, and the serving journey leaves its extras at the head', () => {
    const save = v53(2);
    migrateJourneys54(save);
    const sn = save.business.service[0]!;
    const slots = unpackTyped(sn.qCohort, Int32Array).length / 2;
    expect(slots).toBe(128);
    const q = unpackTyped(sn.qCohort, Int32Array);
    expect(unpackTyped(sn.qCount, Uint16Array)[0]).toBe(3);
    expect(Array.from(q.subarray(0, 3))).toEqual([3, 4, CAP + 11]);
    expect(Array.from(unpackTyped(sn.qSize, Int32Array).subarray(0, 3))).toEqual([1, 1, 1]);
    expect(unpackTyped(sn.queueLen, Int32Array)[0]).toBe(3);
    expect(unpackTyped(sn.qHead, Uint16Array)[0]).toBe(0);
    expect(unpackTyped(sn.serving, Int32Array)[1]).toBe(0);
    expect(unpackTyped(sn.servingSize, Int32Array)[1]).toBe(1);
    expect(unpackTyped(sn.qCount, Uint16Array)[1]).toBe(2);
    expect(Array.from(q.subarray(slots, slots + 2))).toEqual([1, 2]);
  });

  it('sends what a full ring cannot hold to the evicted list', () => {
    const save = v53(1);
    const sn = save.business.service[0]!;
    // 32 entries of the 4 member journey fill the 128 slots, and the 2 extras of the serving journey go ahead of them.
    sn.qCohort = packTyped(new Int32Array(OLD_SLOTS).fill(2));
    sn.qHead = packTyped(Uint16Array.of(0));
    sn.qCount = packTyped(Uint16Array.of(OLD_SLOTS));
    sn.serving = packTyped(Int32Array.of(0));
    migrateJourneys54(save);
    expect(unpackTyped(sn.qCount, Uint16Array)[0]).toBe(128);
    expect(sn.evictedCount).toBe(2);
    const q = unpackTyped(sn.qCohort, Int32Array);
    expect(Array.from(q.subarray(0, 2))).toEqual([1, 2]);
    expect(Array.from(unpackTyped(sn.evicted, Int32Array))).toEqual([7, 8]);
  });

  it('writes a table that serviceLoad accepts', () => {
    const sim = ownedSim();
    buildTestAirport(sim);
    expect(buildTestTerminal(sim, { checkIn: 4, security: 2, gateDesk: 2 })).toEqual([]);
    const table = sim.business.serviceNodes[0]!;
    expect(table.count).toBeGreaterThan(1);
    const save = v53(table.count);
    migrateJourneys54(save);
    const { qCohort, ...rest } = save.business.service[0]!;
    expect(serviceLoad(table, { ...rest, qPax: qCohort })).toBe(true);
    expect(table.qCount[0]).toBe(3);
    expect(table.qPax[0]).toBe(3);
  });

  it('leaves a save without cohorts or passengers alone', () => {
    const empty = { business: {} };
    migrateJourneys54(empty);
    expect(empty).toEqual({ business: {} });
  });
});
