import { PROFILES } from '@data/index';
import { TRAIT, TRAIT_COUNT, writeTraits } from '../passengers/traits';
import { Stage, arrivalStage } from '../passengers/journeys';
import type { LegacyServiceSave } from './legacyService';
import { packTyped, unpackTyped } from './pack';

/** Member block size of saves before version 54, frozen. */
const OLD_MAX_GROUP = 6;
/** Cohort capacity of saves before version 54, frozen. Queue ids from here up name a visiting passenger. */
const OLD_PAX_BASE = 200000;
/** Slots per queue ring in saves before version 54 when a table cannot tell, frozen. */
const OLD_QUEUE_SLOTS = 32;
/** Slots per queue ring from version 54 on. */
const NEW_QUEUE_SLOTS = 128;
/** The wheel of the cohort journeys: bucket count and ticks per bucket. */
const WHEEL = 4096;
const STEP = 5;
/** The bit of the cohort flags that marks reduced mobility. */
const FLAG_SLOW_BIT = 2;
/** Passenger mode of a free slot and the visit of an orphan in the saved store. */
const MODE_FREE = 0;
const VISIT_ORPHAN = 5;

type Column = Int16Array | Uint8Array | Uint16Array | Int32Array | Uint32Array;
type Ctor = { new (length: number): Column; new (buffer: ArrayBuffer): Column; BYTES_PER_ELEMENT: number };

/** The cohort columns a journey copies from its old cohort, with their element types. */
const COPIED: Record<string, Ctor> = {
  flight: Int16Array, profile: Uint8Array, stage: Uint8Array, node: Int32Array, timer: Int32Array, building: Uint8Array,
  walkFromX: Int16Array, walkFromY: Int16Array, walkToX: Int16Array, walkToY: Int16Array, walkStart: Int32Array,
  needTick: Int32Array, serial: Int32Array, born: Int32Array, waitStart: Int32Array, recipeSeed: Uint32Array,
  flags: Uint8Array, bags: Uint8Array, spendBudget: Uint16Array, satisfaction: Uint8Array,
};
const NAMES = Object.keys(COPIED);
/** Columns that start at -1 in a slot nobody uses. */
const MINUS_ONE = new Set(['walkStart', 'waitStart']);
/** The stages a journey waits in a service queue in, off the wheel. */
const QUEUED = new Set<number>([Stage.CheckIn, Stage.Security, Stage.Gate, Stage.Immigration, Stage.Customs, Stage.Emigration, Stage.SecExit]);

interface OldCohorts {
  hi: number;
  freeHead: number;
  missed: number;
  active: number;
  arr?: number[];
  arrays: Record<string, string>;
  passengers?: { hi: number; freeHead?: number; live: number; arrays: Record<string, string> };
}

interface Journey {
  /** Old cohort id, -1 for an orphan. */
  c: number;
  /** Member index in the old cohort and its member count. */
  i: number;
  n: number;
  /** Satisfaction of the journey: the passenger's when spawned, else the cohort's. */
  sat: number;
  /** True when the slot holds a passenger of the saved store. */
  spawned: boolean;
}

/** Share i of n of an amount v, so the shares add up to v. */
function share(v: number, i: number, n: number): number {
  return Math.floor(v / n) + (i < v % n ? 1 : 0);
}

/** Reads a packed column, or zeros of `length` when the save has none. */
function column(text: string | undefined, ctor: Ctor, length: number): Column {
  return text === undefined ? new ctor(length) : unpackTyped(text, ctor);
}

/** Rewrites the cohorts and the passenger store of a save before version 54 to one passenger per journey (PX10). */
export function migrateJourneys54(save: unknown): void {
  const root = save as { cohorts?: OldCohorts; business?: { service?: LegacyServiceSave[] } };
  const co = root.cohorts;
  const ps = co?.passengers;
  // A save with no size column already has the one slot layout (a test may relabel a current save as an old one).
  if (!co || !ps || co.arrays.size === undefined) return;
  const oldHi = co.hi;
  const cap = PROFILES.passengers.capacity;
  const old: Record<string, Column> = {};
  for (const k of NAMES) old[k] = column(co.arrays[k], COPIED[k]!, oldHi);
  const size = co.arrays.size !== undefined ? unpackTyped(co.arrays.size, Uint8Array) : new Uint8Array(oldHi);
  const pax = co.arrays.pax !== undefined ? unpackTyped(co.arrays.pax, Int32Array) : new Int32Array(oldHi * OLD_MAX_GROUP).fill(-1);
  const group = column(ps.arrays.group, Int32Array, ps.hi) as Int32Array;
  const member = column(ps.arrays.member, Uint8Array, ps.hi) as Uint8Array;
  const mode = column(ps.arrays.mode, Uint8Array, ps.hi) as Uint8Array;
  const visit = column(ps.arrays.visit, Uint8Array, ps.hi) as Uint8Array;
  const target = column(ps.arrays.target, Int32Array, ps.hi) as Int32Array;
  const seed = column(ps.arrays.seed, Uint32Array, ps.hi) as Uint32Array;
  const sat = column(ps.arrays.sat, Uint8Array, ps.hi) as Uint8Array;
  const psHi = ps.hi;

  const journeys = new Map<number, Journey>();
  const slotsOf = new Map<number, number[]>();
  for (let p = 0; p < psHi; p++) {
    if (mode[p] === MODE_FREE) continue;
    const c = group[p]!;
    if (c < 0 || visit[p] === VISIT_ORPHAN) {
      journeys.set(p, { c: -1, i: 0, n: 1, sat: sat[p]!, spawned: true });
      continue;
    }
    journeys.set(p, { c, i: member[p]!, n: Math.max(1, size[c]!), sat: sat[p]!, spawned: true });
    const list = slotsOf.get(c) ?? [];
    list[member[p]!] = p;
    slotsOf.set(c, list);
  }
  for (const [c, list] of slotsOf) slotsOf.set(c, list.filter((p) => p !== undefined));

  // Unspawned cohorts get new slots, lowest free first. What does not fit is dropped and counted.
  let missed = co.missed;
  let active = co.active;
  const arr = co.arr ?? [0, 0, 0, 0];
  const flActive = co.arrays.flActive !== undefined ? (column(co.arrays.flActive, Int32Array, 0) as Int32Array) : null;
  let next = 0;
  const nextFree = (): number => {
    while (next < cap && (journeys.has(next) || (next < psHi && mode[next] !== MODE_FREE))) next++;
    return next < cap ? next++ : -1;
  };
  for (let c = 0; c < oldHi; c++) {
    const st = old.stage![c]!;
    if (st === Stage.Free || pax[c * OLD_MAX_GROUP]! >= 0) continue;
    const n = size[c]!;
    const list: number[] = [];
    for (let i = 0; i < n; i++) {
      const slot = nextFree();
      if (slot < 0) {
        if (arrivalStage(st)) {
          arr[3] = (arr[3] ?? 0) - 1;
          arr[2] = (arr[2] ?? 0) + 1;
        } else {
          missed++;
          active--;
          if (flActive) flActive[old.flight![c]!]!--;
        }
        continue;
      }
      journeys.set(slot, { c, i, n, sat: old.satisfaction![c]!, spawned: false });
      list.push(slot);
    }
    slotsOf.set(c, list);
  }

  let hi = 0;
  for (const slot of journeys.keys()) hi = Math.max(hi, slot + 1);
  const out: Record<string, Column> = {};
  for (const k of NAMES) {
    out[k] = new (COPIED[k]!)(hi);
    if (MINUS_ONE.has(k)) out[k]!.fill(-1);
  }
  const traits = new Float64Array(TRAIT_COUNT);
  const targetOut = new Int32Array(target);
  for (const [slot, j] of journeys) {
    if (j.c < 0) {
      out.stage![slot] = Stage.Missed;
      out.building![slot] = Math.max(0, target[slot]!);
      out.node![slot] = -1;
      out.satisfaction![slot] = j.sat;
      targetOut[slot] = -1;
      continue;
    }
    for (const k of NAMES) out[k]![slot] = old[k]![j.c]!;
    out.satisfaction![slot] = j.sat;
    out.bags![slot] = share(old.bags![j.c]!, j.i, j.n);
    out.spendBudget![slot] = share(old.spendBudget![j.c]!, j.i, j.n);
    if (j.spawned) {
      writeTraits(seed[slot]!, old.profile![j.c]!, traits);
      const flags = old.flags![j.c]! & ~FLAG_SLOW_BIT;
      out.flags![slot] = traits[TRAIT.Slow] === 1 ? flags | FLAG_SLOW_BIT : flags;
    } else out.recipeSeed![slot] = (old.recipeSeed![j.c]! + j.i) >>> 0;
  }

  // The free list runs ascending through `next`; the journey wheel uses the same link for the journeys it holds.
  const link = new Int32Array(hi).fill(-1);
  let freeHead = -1;
  let lastFree = -1;
  for (let s = 0; s < hi; s++) {
    if (journeys.has(s)) continue;
    if (lastFree < 0) freeHead = s;
    else link[lastFree] = s;
    lastFree = s;
  }
  const wheel = new Int32Array(WHEEL).fill(-1);
  const stage = out.stage!;
  const timer = out.timer!;
  for (let s = 0; s < hi; s++) {
    const st = stage[s]!;
    if (!journeys.has(s) || st === Stage.Free || st === Stage.Missed || st === Stage.Boarded || QUEUED.has(st)) continue;
    const b = Math.ceil(timer[s]! / STEP) & (WHEEL - 1);
    link[s] = wheel[b]!;
    wheel[b] = s;
  }

  const arrays: Record<string, string> = {};
  for (const [k, v] of Object.entries(co.arrays)) if (!(k in COPIED)) arrays[k] = v;
  for (const k of ['size', 'pax', 'dwellMask', 'dwellX', 'dwellY', 'dwellWalk']) delete arrays[k];
  for (const k of NAMES) arrays[k] = packTyped(out[k]!);
  arrays.next = packTyped(link);
  arrays.wheelHead = packTyped(wheel);
  if (flActive) arrays.flActive = packTyped(flActive);
  co.arrays = arrays;
  co.hi = hi;
  co.freeHead = freeHead;
  co.missed = missed;
  co.active = active;
  if (co.arr) co.arr = arr;

  ps.arrays.target = packTyped(targetOut);
  delete ps.arrays.group;
  delete ps.arrays.member;
  delete ps.freeHead;
  ps.hi = hi;

  const idsOf = (id: number): number[] => {
    if (id >= OLD_PAX_BASE) return [id - OLD_PAX_BASE + cap];
    return slotsOf.get(id) ?? [];
  };
  for (const sn of root.business?.service ?? []) migrateTable(sn, idsOf);
}

/** Rebuilds the queue ring of every node of a service table in the new slot layout. */
function migrateTable(sn: LegacyServiceSave, idsOf: (id: number) => number[]): void {
  const count = sn.count;
  const serving = unpackTyped(sn.serving, Int32Array);
  const servingSize = unpackTyped(sn.servingSize, Int32Array);
  const qCohort = unpackTyped(sn.qCohort, Int32Array);
  const qHead = unpackTyped(sn.qHead, Uint16Array);
  const qCount = unpackTyped(sn.qCount, Uint16Array);
  const evictedOld = unpackTyped(sn.evicted, Int32Array);
  const oldSlots = count > 0 ? Math.round(qCohort.length / count) : OLD_QUEUE_SLOTS;
  const slots = NEW_QUEUE_SLOTS;
  const nCohort = new Int32Array(count * slots);
  const nSize = new Int32Array(count * slots);
  const nCount = new Uint16Array(count);
  const nLen = new Int32Array(count);
  const nServing = new Int32Array(serving);
  const nServingSize = new Int32Array(servingSize);
  const evicted: number[] = [];
  for (const id of evictedOld) evicted.push(...idsOf(id));
  for (let k = 0; k < count; k++) {
    const line: number[] = [];
    if (serving[k]! >= 0) {
      const members = idsOf(serving[k]!);
      if (members.length === 0) {
        nServing[k] = -1;
        nServingSize[k] = 0;
      } else {
        nServing[k] = members[0]!;
        nServingSize[k] = 1;
        for (let m = 1; m < members.length; m++) line.push(members[m]!);
      }
    }
    for (let q = 0; q < qCount[k]!; q++) line.push(...idsOf(qCohort[k * oldSlots + ((qHead[k]! + q) % oldSlots)]!));
    const kept = Math.min(slots, line.length);
    for (let q = 0; q < kept; q++) {
      nCohort[k * slots + q] = line[q]!;
      nSize[k * slots + q] = 1;
    }
    for (let q = kept; q < line.length; q++) evicted.push(line[q]!);
    nCount[k] = kept;
    nLen[k] = kept;
  }
  sn.serving = packTyped(nServing);
  sn.servingSize = packTyped(nServingSize);
  sn.qCohort = packTyped(nCohort);
  sn.qSize = packTyped(nSize);
  sn.qHead = packTyped(new Uint16Array(count));
  sn.qCount = packTyped(nCount);
  sn.queueLen = packTyped(nLen);
  sn.evictedCount = evicted.length;
  sn.evicted = packTyped(Int32Array.from(evicted));
}
