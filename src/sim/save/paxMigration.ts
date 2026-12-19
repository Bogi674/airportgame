import { NEED_COUNT, NEED_KEYS } from '@data/schemas/needs';
import { Stage } from '../passengers/journeys';
import { PAX_MODE, PAX_STEP, PAX_WHEEL, VISIT, type PassengersSave } from '../passengers/passengers';
import { TRAIT_COUNT, needRatePerTick, writeTraits } from '../passengers/traits';
import type { LegacyServiceSave } from './legacyService';
import { packTyped, unpackTyped } from './pack';

/** Member block size of saves before version 54, frozen. */
const OLD_MAX_GROUP = 6;
const M = OLD_MAX_GROUP;
/** Cohort capacity of saves before version 54, frozen. */
const OLD_COHORT_CAP = 200000;
/** The flag bit of a sub cohort before version 49. */
const OLD_FLAG_SUB = 1;
const NEED_SHOP = NEED_KEYS.indexOf('shop');
const NEED_TOILET = NEED_KEYS.indexOf('toilet');

interface OldCohorts {
  hi: number;
  freeHead: number;
  arrays: Record<string, string | undefined>;
  passengers?: PassengersSave;
}

/** The typed arrays of the passenger store as the migration fills them, one slot per member. */
class NewPax {
  seed: number[] = [];
  need: number[] = [];
  sat: number[] = [];
  group: number[] = [];
  member: number[] = [];
  mode: number[] = [];
  visit: number[] = [];
  visitNeed: number[] = [];
  node: number[] = [];
  target: number[] = [];
  timer: number[] = [];
  waitStart: number[] = [];
  fromX: number[] = [];
  fromY: number[] = [];
  toX: number[] = [];
  toY: number[] = [];
  walkStart: number[] = [];
  next: number[] = [];
  readonly wheelHead = new Int32Array(PAX_WHEEL).fill(-1);

  add(seed: number, needs: ArrayLike<number>, sat: number, group: number, member: number): number {
    const p = this.seed.length;
    this.seed.push(seed);
    for (let k = 0; k < NEED_COUNT; k++) this.need.push(needs[k]!);
    this.sat.push(sat);
    this.group.push(group);
    this.member.push(member);
    this.mode.push(PAX_MODE.Dwelling);
    this.visit.push(VISIT.None);
    this.visitNeed.push(0);
    this.node.push(-1);
    this.target.push(-1);
    this.timer.push(0);
    this.waitStart.push(-1);
    this.fromX.push(0);
    this.fromY.push(0);
    this.toX.push(0);
    this.toY.push(0);
    this.walkStart.push(-1);
    this.next.push(-1);
    return p;
  }

  /** Puts p in the wheel bucket of its timer, as PassengerStore.link does. */
  link(p: number): void {
    const b = Math.ceil(this.timer[p]! / PAX_STEP) & (PAX_WHEEL - 1);
    this.next[p] = this.wheelHead[b]!;
    this.wheelHead[b] = p;
  }

  save(): PassengersSave {
    const n = this.seed.length;
    const arrays: Record<string, string> = {
      seed: packTyped(Uint32Array.from(this.seed)),
      sat: packTyped(Uint8Array.from(this.sat)),
      group: packTyped(Int32Array.from(this.group)),
      member: packTyped(Uint8Array.from(this.member)),
      mode: packTyped(Uint8Array.from(this.mode)),
      heading: packTyped(new Uint8Array(n)),
      x: packTyped(new Float32Array(n)),
      y: packTyped(new Float32Array(n)),
      visit: packTyped(Uint8Array.from(this.visit)),
      visitNeed: packTyped(Uint8Array.from(this.visitNeed)),
      node: packTyped(Int32Array.from(this.node)),
      target: packTyped(Int32Array.from(this.target)),
      timer: packTyped(Int32Array.from(this.timer)),
      waitStart: packTyped(Int32Array.from(this.waitStart)),
      fromX: packTyped(Int16Array.from(this.fromX)),
      fromY: packTyped(Int16Array.from(this.fromY)),
      toX: packTyped(Int16Array.from(this.toX)),
      toY: packTyped(Int16Array.from(this.toY)),
      walkStart: packTyped(Int32Array.from(this.walkStart)),
      next: packTyped(Int32Array.from(this.next)),
      need: packTyped(Uint16Array.from(this.need)),
      wheelHead: packTyped(this.wheelHead),
    };
    return { hi: n, freeHead: -1, live: n, arrays };
  }
}

function arr<T extends ArrayBufferView>(a: Record<string, string | undefined>, key: string, ctor: { new (b: ArrayBuffer): T; BYTES_PER_ELEMENT: number }, fill: T): T {
  const text = a[key];
  return text === undefined ? fill : unpackTyped(text, ctor);
}

/**
 * Version 48 to 49 (PX6): cohort member blocks move into the individual passenger store and sub cohorts become per
 * passenger visits. Groups still at the curb or the aircraft door, and missed ones waiting for a queue to let them
 * go, spawn later and get no passengers here. A sub cohort on a visit joins its main group when that group waits
 * airside with room for it, as a rejoin would, and otherwise carries on as a group of its own that waits airside for
 * its members. A sub cohort in a toilet queue keeps its place for its first member; the others walk back to the
 * queue. Cohort ids past the cohort slots in a queue name a passenger.
 */
export function migratePassengers49(save: { tick?: number; cohorts?: unknown; business?: unknown }): void {
  const co = save.cohorts as OldCohorts | undefined;
  if (!co || typeof co.hi !== 'number' || !co.arrays || co.passengers) return;
  const a = co.arrays;
  const hi = co.hi;
  const tick = save.tick ?? 0;
  const lastTick = Math.max(0, tick - 1);
  const stage = arr(a, 'stage', Uint8Array, new Uint8Array(hi));
  const size = arr(a, 'size', Uint8Array, new Uint8Array(hi));
  const profile = arr(a, 'profile', Uint8Array, new Uint8Array(hi));
  const flags = arr(a, 'flags', Uint8Array, new Uint8Array(hi));
  const flight = arr(a, 'flight', Int16Array, new Int16Array(hi));
  const node = arr(a, 'node', Int32Array, new Int32Array(hi).fill(-1));
  const timer = arr(a, 'timer', Int32Array, new Int32Array(hi));
  const next = arr(a, 'next', Int32Array, new Int32Array(hi));
  const needTick = arr(a, 'needTick', Int32Array, new Int32Array(hi));
  const waitStart = arr(a, 'waitStart', Int32Array, new Int32Array(hi).fill(-1));
  const walkFromX = arr(a, 'walkFromX', Int16Array, new Int16Array(hi));
  const walkFromY = arr(a, 'walkFromY', Int16Array, new Int16Array(hi));
  const walkToX = arr(a, 'walkToX', Int16Array, new Int16Array(hi));
  const walkToY = arr(a, 'walkToY', Int16Array, new Int16Array(hi));
  const walkStart = arr(a, 'walkStart', Int32Array, new Int32Array(hi).fill(-1));
  const parent = arr(a, 'parent', Int32Array, new Int32Array(hi).fill(-1));
  const target = arr(a, 'target', Int32Array, new Int32Array(hi).fill(-1));
  const visitNeed = arr(a, 'visitNeed', Uint8Array, new Uint8Array(hi));
  const memberSeed = arr(a, 'memberSeed', Uint32Array, new Uint32Array(hi * M));
  const memberSat = arr(a, 'memberSat', Uint8Array, new Uint8Array(hi * M));
  const memberNeed = arr(a, 'memberNeed', Uint16Array, new Uint16Array(hi * M * NEED_COUNT));
  const wheelHead = arr(a, 'wheelHead', Int32Array, new Int32Array(PAX_WHEEL).fill(-1));
  const pax = new Int32Array(hi * M).fill(-1);
  const out = new NewPax();
  const traits = new Float64Array(TRAIT_COUNT);
  let freeHead = co.freeHead;

  // Brings the member levels of cohort c up to lastTick, as bringNeeds does.
  const bring = (c: number): void => {
    const dt = Math.max(0, lastTick - needTick[c]!);
    needTick[c] = lastTick;
    if (dt === 0) return;
    for (let i = 0; i < size[c]!; i++) {
      writeTraits(memberSeed[c * M + i]!, profile[c]!, traits);
      const base = (c * M + i) * NEED_COUNT;
      for (let k = 0; k < NEED_SHOP; k++) memberNeed[base + k] = Math.min(65535, memberNeed[base + k]! + Math.floor(needRatePerTick(k, traits[k]!) * dt));
    }
  };
  const visiting = (st: number): boolean => st === Stage.ToVisit || st === Stage.Visit || st === Stage.VisitQueue || st === Stage.Rejoin;
  const unspawned = (st: number): boolean => st === Stage.Free || st === Stage.Curb || st === Stage.Deboard || st === Stage.Missed || st === Stage.Boarded;

  // Groups first, so a sub cohort finds the passengers of its main group in place.
  for (let c = 0; c < hi; c++) {
    if (unspawned(stage[c]!) || visiting(stage[c]!)) continue;
    for (let i = 0; i < size[c]!; i++) {
      const b = c * M + i;
      pax[b] = out.add(memberSeed[b]!, memberNeed.subarray(b * NEED_COUNT, (b + 1) * NEED_COUNT), memberSat[b]!, c, i);
    }
  }
  // The queue entries of sub cohorts in a toilet queue, by cohort id: the first member's passenger takes them over.
  const queueTaker = new Map<number, number>();
  for (let c = 0; c < hi; c++) {
    const st = stage[c]!;
    if (!visiting(st)) continue;
    const p = parent[c]!;
    const joins =
      (flags[c]! & OLD_FLAG_SUB) !== 0 && p >= 0 && p < hi && stage[p] === Stage.Airside && flight[p] === flight[c] && (flags[p]! & OLD_FLAG_SUB) === 0 && size[p]! + size[c]! <= M;
    const g = joins ? p : c;
    if (joins) {
      bring(p);
      bring(c);
      // The main group's passengers were added before its levels were brought up.
      for (let i = 0; i < size[p]!; i++) {
        const q = pax[p * M + i]!;
        for (let k = 0; k < NEED_COUNT; k++) out.need[q * NEED_COUNT + k] = memberNeed[(p * M + i) * NEED_COUNT + k]!;
      }
    }
    const first = joins ? size[p]! : 0;
    const need = visitNeed[c]!;
    for (let i = 0; i < size[c]!; i++) {
      const b = c * M + i;
      const q = out.add(memberSeed[b]!, memberNeed.subarray(b * NEED_COUNT, (b + 1) * NEED_COUNT), memberSat[b]!, g, first + i);
      pax[g * M + first + i] = q;
      out.visitNeed[q] = need;
      out.fromX[q] = walkFromX[c]!;
      out.fromY[q] = walkFromY[c]!;
      out.toX[q] = walkToX[c]!;
      out.toY[q] = walkToY[c]!;
      out.walkStart[q] = walkStart[c]!;
      out.target[q] = target[c]!;
      out.node[q] = need === NEED_TOILET ? node[c]! : -1;
      if (st === Stage.VisitQueue && i === 0) {
        out.visit[q] = VISIT.Queue;
        out.mode[q] = PAX_MODE.Queued;
        out.waitStart[q] = waitStart[c]!;
        queueTaker.set(c, q);
        continue;
      }
      out.visit[q] = st === Stage.Visit ? VISIT.Visit : st === Stage.Rejoin ? VISIT.Back : VISIT.ToVisit;
      out.mode[q] = st === Stage.Visit ? PAX_MODE.Dwelling : PAX_MODE.Walking;
      out.timer[q] = st === Stage.VisitQueue ? tick + PAX_STEP : timer[c]!;
      out.link(q);
    }
    if (joins) {
      size[p] = size[p]! + size[c]!;
      // Off the cohort wheel unless it waited in a queue, then onto the free list.
      if (st !== Stage.VisitQueue) unlinkCohort(wheelHead, next, timer, c);
      stage[c] = Stage.Free;
      next[c] = freeHead;
      freeHead = c;
      continue;
    }
    // A group of its own now, waiting airside for its members.
    stage[c] = Stage.Airside;
    flags[c] = flags[c]! & ~OLD_FLAG_SUB;
    if (st === Stage.VisitQueue) {
      timer[c] = tick + PAX_STEP;
      const b = Math.ceil(timer[c]! / PAX_STEP) & (PAX_WHEEL - 1);
      next[c] = wheelHead[b]!;
      wheelHead[b] = c;
    }
  }
  for (let c = 0; c < hi; c++) flags[c] = flags[c]! & ~OLD_FLAG_SUB;
  if (queueTaker.size > 0) retargetQueues(save.business, queueTaker);

  for (const k of ['memberSeed', 'memberSat', 'memberNeed', 'parent', 'target', 'visitNeed']) delete a[k];
  a.stage = packTyped(stage);
  a.size = packTyped(size);
  a.flags = packTyped(flags);
  a.timer = packTyped(timer);
  a.next = packTyped(next);
  a.needTick = packTyped(needTick);
  a.wheelHead = packTyped(wheelHead);
  a.pax = packTyped(pax);
  co.freeHead = freeHead;
  co.passengers = out.save();
}

/** Takes cohort c out of its wheel bucket in the saved wheel arrays, as Cohorts.unlink does. */
function unlinkCohort(wheelHead: Int32Array, next: Int32Array, timer: Int32Array, c: number): void {
  const b = Math.ceil(timer[c]! / PAX_STEP) & (PAX_WHEEL - 1);
  let prev = -1;
  let cur = wheelHead[b]!;
  while (cur >= 0 && cur !== c) {
    prev = cur;
    cur = next[cur]!;
  }
  if (cur < 0) return;
  if (prev < 0) wheelHead[b] = next[c]!;
  else next[prev] = next[c]!;
}

/**
 * Hands the toilet queue places of migrated sub cohorts to the passenger that took each over: the entry, the served
 * slot or the evicted entry names that passenger, and a queued entry shrinks to one person.
 */
function retargetQueues(business: unknown, taker: Map<number, number>): void {
  const tables = (business as { service?: LegacyServiceSave[] } | undefined)?.service ?? [];
  const base = OLD_COHORT_CAP;
  for (const sn of tables) {
    const qCohort = unpackTyped(sn.qCohort, Int32Array);
    const qSize = unpackTyped(sn.qSize, Int32Array);
    const queueLen = unpackTyped(sn.queueLen, Int32Array);
    const qHead = unpackTyped(sn.qHead, Uint16Array);
    const qCount = unpackTyped(sn.qCount, Uint16Array);
    const serving = unpackTyped(sn.serving, Int32Array);
    const evicted = unpackTyped(sn.evicted, Int32Array);
    const slots = sn.count > 0 ? qCohort.length / sn.count : 0;
    for (let k = 0; k < sn.count; k++) {
      const s = serving[k]!;
      if (taker.has(s)) serving[k] = base + taker.get(s)!;
      for (let i = 0; i < qCount[k]!; i++) {
        const slot = k * slots + ((qHead[k]! + i) % slots);
        const c = qCohort[slot]!;
        if (!taker.has(c)) continue;
        queueLen[k] = queueLen[k]! - (qSize[slot]! - 1);
        qSize[slot] = 1;
        qCohort[slot] = base + taker.get(c)!;
      }
    }
    for (let i = 0; i < evicted.length; i++) if (taker.has(evicted[i]!)) evicted[i] = base + taker.get(evicted[i]!)!;
    sn.qCohort = packTyped(qCohort);
    sn.qSize = packTyped(qSize);
    sn.queueLen = packTyped(queueLen);
    sn.serving = packTyped(serving);
    sn.evicted = packTyped(evicted);
  }
}
