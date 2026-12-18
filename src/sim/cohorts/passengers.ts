import { PROFILES } from '@data/index';
import { NEED_COUNT } from '@data/schemas/needs';
import { foldU32 } from '../hash';
import { packTyped, unpackInto } from '../save/pack';

/** What a passenger's position follows. Free marks an unused slot. */
export const PAX_MODE = { Free: 0, Walking: 1, Queued: 2, Dwelling: 3, Served: 4, Seated: 5 } as const;

/**
 * Where a passenger is in a visit of its own (PX6). None: it is with its group. ToVisit: walking to a visit point or a
 * toilet node. Queue: waiting or served at a toilet node. Visit: at the visit point. Back: walking back to its group.
 * Orphan: its group left while it waited in a queue; the slot is freed when the queue lets it go.
 */
export const VISIT = { None: 0, ToVisit: 1, Queue: 2, Visit: 3, Back: 4, Orphan: 5 } as const;

/** Wheel buckets and the beat they turn at, in ticks. The same as the cohort wheel. */
export const PAX_WHEEL = 4096;
export const PAX_STEP = 5;

type PaxArray = Uint8Array | Uint16Array | Int16Array | Int32Array | Uint32Array | Float32Array;
type PaxCtor = { new (buffer: ArrayBuffer): PaxArray; BYTES_PER_ELEMENT: number };

export interface PassengersSave {
  hi: number;
  freeHead: number;
  live: number;
  arrays: Record<string, string>;
}

/**
 * Individual passengers (PX6): a struct of arrays allocated once, with a free list. The group id of a passenger is its
 * cohort slot, and `member` its index in that cohort. Visiting passengers sit in a timer wheel of their own.
 * Positions are in metres in the frame of their grid's logical cells (cell corner 0, 0 at the origin).
 */
export class PassengerStore {
  readonly cap = PROFILES.passengers.capacity;
  /** Trait seed, the NEED_COUNT need levels (1 000 is the threshold) and satisfaction 0 to 100. */
  seed = new Uint32Array(this.cap);
  need = new Uint16Array(this.cap * NEED_COUNT);
  sat = new Uint8Array(this.cap);
  group = new Int32Array(this.cap).fill(-1);
  member = new Uint8Array(this.cap);
  mode = new Uint8Array(this.cap);
  heading = new Uint8Array(this.cap);
  x = new Float32Array(this.cap);
  y = new Float32Array(this.cap);
  /** Visit state, see VISIT, the need it serves, its toilet node (-1 for none), its anchor cell (-1 for none; for an orphan the grid index of its queue) and wake tick. */
  visit = new Uint8Array(this.cap);
  visitNeed = new Uint8Array(this.cap);
  node = new Int32Array(this.cap).fill(-1);
  target = new Int32Array(this.cap).fill(-1);
  timer = new Int32Array(this.cap);
  /** Tick it joined a toilet queue, -1 when not waiting. */
  waitStart = new Int32Array(this.cap).fill(-1);
  /** Path state of a visit walk: the logical cells of the walk nodes it left and heads for, and the tick it began (-1 for none). */
  fromX = new Int16Array(this.cap);
  fromY = new Int16Array(this.cap);
  toX = new Int16Array(this.cap);
  toY = new Int16Array(this.cap);
  walkStart = new Int32Array(this.cap).fill(-1);
  /**
   * Movement (PX7). The goal the placement asks for in metres and the heading at it, the waypoint the passenger walks
   * to, the grid its position is on (-1 unknown), 1 when it is drawn and moves, and its seat on that grid (-1 for none).
   * The position x, y follows the goal at walking speed. A position on another grid, or of a passenger not shown yet,
   * jumps to the goal.
   */
  gx = new Float32Array(this.cap);
  gy = new Float32Array(this.cap);
  gHead = new Uint8Array(this.cap);
  wx = new Float32Array(this.cap);
  wy = new Float32Array(this.cap);
  pgrid = new Int16Array(this.cap).fill(-1);
  shown = new Uint8Array(this.cap);
  seat = new Int32Array(this.cap).fill(-1);
  /**
   * Queue lane following (PX9). The index in its grid's queueLines of the drawn line the passenger follows (-1 for none)
   * and its arc position in metres from the line's head. A follower moves on the line's polyline, never on the grid.
   */
  qline = new Int16Array(this.cap).fill(-1);
  qs = new Float32Array(this.cap);
  /** Walk speed in m/s, 0 until the cohorts work it out. Derived from the seed and the profile, never saved. */
  speed = new Float32Array(this.cap);
  /** Free list link and wheel link. */
  next = new Int32Array(this.cap);
  readonly wheelHead = new Int32Array(PAX_WHEEL).fill(-1);
  /** One past the highest slot ever used, the head of the free list and the slots in use. */
  hi = 0;
  freeHead = -1;
  live = 0;
  private readonly xBits = new Uint32Array(this.x.buffer);
  private readonly gxBits = new Uint32Array(this.gx.buffer);
  private readonly gyBits = new Uint32Array(this.gy.buffer);
  private readonly wxBits = new Uint32Array(this.wx.buffer);
  private readonly wyBits = new Uint32Array(this.wy.buffer);
  private readonly yBits = new Uint32Array(this.y.buffer);
  private readonly qsBits = new Uint32Array(this.qs.buffer);

  /** Slots still free. */
  spare(): number {
    return this.cap - this.live;
  }

  /** A free slot for a member of group g, reset to no visit, or -1 when the store is full. */
  alloc(g: number, member: number): number {
    let p: number;
    if (this.freeHead >= 0) {
      p = this.freeHead;
      this.freeHead = this.next[p]!;
    } else if (this.hi < this.cap) p = this.hi++;
    else return -1;
    this.live++;
    this.group[p] = g;
    this.member[p] = member;
    this.mode[p] = PAX_MODE.Dwelling;
    this.visit[p] = VISIT.None;
    this.visitNeed[p] = 0;
    this.node[p] = -1;
    this.target[p] = -1;
    this.waitStart[p] = -1;
    this.walkStart[p] = -1;
    this.pgrid[p] = -1;
    this.shown[p] = 0;
    this.seat[p] = -1;
    this.qline[p] = -1;
    this.qs[p] = 0;
    this.speed[p] = 0;
    this.next[p] = -1;
    return p;
  }

  /** Returns a slot to the free list. The caller has taken it out of the wheel. */
  free(p: number): void {
    this.mode[p] = PAX_MODE.Free;
    this.visit[p] = VISIT.None;
    this.group[p] = -1;
    this.next[p] = this.freeHead;
    this.freeHead = p;
    this.live--;
  }

  /** Sets the wake tick, never before the next wheel beat after `now`, and puts the passenger in its bucket. */
  schedule(p: number, wake: number, now: number): void {
    this.timer[p] = Math.max(wake, now + PAX_STEP);
    this.link(p);
  }

  /** Puts a passenger in the bucket of its wake tick. */
  link(p: number): void {
    const b = this.bucketOf(p);
    this.next[p] = this.wheelHead[b]!;
    this.wheelHead[b] = p;
  }

  /** Takes a passenger out of its wheel bucket. Nothing happens when it is not there. */
  unlink(p: number): void {
    const b = this.bucketOf(p);
    let prev = -1;
    let cur = this.wheelHead[b]!;
    while (cur >= 0 && cur !== p) {
      prev = cur;
      cur = this.next[cur]!;
    }
    if (cur < 0) return;
    if (prev < 0) this.wheelHead[b] = this.next[p]!;
    else this.next[prev] = this.next[p]!;
  }

  private bucketOf(p: number): number {
    return Math.ceil(this.timer[p]! / PAX_STEP) & (PAX_WHEEL - 1);
  }

  private slotArrays(): Record<string, PaxArray> {
    return {
      seed: this.seed, sat: this.sat, group: this.group, member: this.member, mode: this.mode, heading: this.heading, x: this.x, y: this.y,
      visit: this.visit, visitNeed: this.visitNeed, node: this.node, target: this.target, timer: this.timer, waitStart: this.waitStart,
      fromX: this.fromX, fromY: this.fromY, toX: this.toX, toY: this.toY, walkStart: this.walkStart, next: this.next,
      gx: this.gx, gy: this.gy, gHead: this.gHead, wx: this.wx, wy: this.wy, pgrid: this.pgrid, shown: this.shown, seat: this.seat,
      qline: this.qline, qs: this.qs,
    };
  }

  saveState(): PassengersSave {
    const arrays: Record<string, string> = {};
    const slots = this.slotArrays();
    for (const k of Object.keys(slots)) arrays[k] = packTyped(slots[k]!.subarray(0, this.hi));
    arrays.need = packTyped(this.need.subarray(0, this.hi * NEED_COUNT));
    arrays.wheelHead = packTyped(this.wheelHead);
    return { hi: this.hi, freeHead: this.freeHead, live: this.live, arrays };
  }

  /** Restores the store. `undefined` gives an empty store. */
  loadState(s: PassengersSave | undefined): void {
    this.mode.fill(PAX_MODE.Free);
    this.visit.fill(VISIT.None);
    this.group.fill(-1);
    this.wheelHead.fill(-1);
    this.pgrid.fill(-1);
    this.shown.fill(0);
    this.seat.fill(-1);
    this.qline.fill(-1);
    this.qs.fill(0);
    this.speed.fill(0);
    if (!s) {
      this.hi = 0;
      this.freeHead = -1;
      this.live = 0;
      return;
    }
    this.hi = s.hi;
    this.freeHead = s.freeHead;
    this.live = s.live;
    const slots = this.slotArrays();
    for (const k of Object.keys(slots)) {
      const a = slots[k]!;
      if (s.arrays[k] !== undefined) unpackInto(s.arrays[k], a, a.constructor as PaxCtor);
    }
    if (s.arrays.need !== undefined) unpackInto(s.arrays.need, this.need, Uint16Array);
    if (s.arrays.wheelHead !== undefined) unpackInto(s.arrays.wheelHead, this.wheelHead, Int32Array);
    if (s.arrays.gx === undefined) {
      // Saves before version 52 hold no movement: everyone stands on its spot, which the next placement makes its goal.
      for (let p = 0; p < this.hi; p++) {
        this.gx[p] = this.wx[p] = this.x[p]!;
        this.gy[p] = this.wy[p] = this.y[p]!;
        this.gHead[p] = this.heading[p]!;
        this.shown[p] = this.mode[p] === PAX_MODE.Free ? 0 : 1;
      }
    }
  }

  /** Folds the store into a running hash. Free slots add only their free list link. */
  hash(h: number): number {
    let acc = foldU32(h, this.hi);
    acc = foldU32(acc, this.freeHead);
    acc = foldU32(acc, this.live);
    for (let p = 0; p < this.hi; p++) {
      acc = foldU32(acc, this.next[p]!);
      if (this.mode[p] === PAX_MODE.Free) continue;
      acc = foldU32(acc, this.seed[p]!);
      for (let k = 0; k < NEED_COUNT; k++) acc = foldU32(acc, this.need[p * NEED_COUNT + k]!);
      acc = foldU32(acc, this.sat[p]!);
      acc = foldU32(acc, this.group[p]!);
      acc = foldU32(acc, this.member[p]!);
      acc = foldU32(acc, this.mode[p]!);
      acc = foldU32(acc, this.heading[p]!);
      acc = foldU32(acc, this.xBits[p]!);
      acc = foldU32(acc, this.yBits[p]!);
      acc = foldU32(acc, this.visit[p]!);
      acc = foldU32(acc, this.visitNeed[p]!);
      acc = foldU32(acc, this.node[p]!);
      acc = foldU32(acc, this.target[p]!);
      acc = foldU32(acc, this.timer[p]!);
      acc = foldU32(acc, this.waitStart[p]!);
      acc = foldU32(acc, this.walkStart[p]!);
      acc = foldU32(acc, this.gxBits[p]!);
      acc = foldU32(acc, this.gyBits[p]!);
      acc = foldU32(acc, this.gHead[p]!);
      acc = foldU32(acc, this.wxBits[p]!);
      acc = foldU32(acc, this.wyBits[p]!);
      acc = foldU32(acc, this.pgrid[p]!);
      acc = foldU32(acc, this.shown[p]!);
      acc = foldU32(acc, this.seat[p]!);
      acc = foldU32(acc, this.qline[p]!);
      acc = foldU32(acc, this.qsBits[p]!);
    }
    for (let b = 0; b < PAX_WHEEL; b++) acc = foldU32(acc, this.wheelHead[b]!);
    return acc;
  }
}
