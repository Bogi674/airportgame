import { describe, expect, it } from 'vitest';
import { BUSINESS } from '@data/index';
import type { TerminalGrid } from '@shared/business';
import { MOUTH_BACK_M, lineLength, lineMouth, lineProject, lineSpots } from '@shared/queueLines';
import { PAX_MODE, PassengerStore } from '@sim/passengers/passengers';
import { PaxMotion } from '@sim/passengers/paxMotion';
import { navIndex } from '@sim/terminal/navGrid';
import { grid, put } from './zoningGrid';

/** A desk at cell (10, 5) facing down, and a serpentine line from its front with three folds. */
const LINE = [21, 13, 21, 25, 15, 25, 15, 13, 9, 13, 9, 25];
const QUEUERS = 6;
const SPEED = 1.2;
const TICKS = 2000;
/** Float32 position storage rounds to about 1e-5 m at these coordinates. */
const EPS = 1e-3;

function hall(): TerminalGrid {
  const g = grid(30, 20);
  put(g, 'checkIn', 10, 5, 0);
  g.queueLines.push({ pts: LINE.slice(), cost: 0 });
  return g;
}

/** Distance from (x, y) to the polyline. */
function offLine(x: number, y: number): number {
  let best = Infinity;
  for (let i = 2; i + 1 < LINE.length; i += 2) {
    const ax = LINE[i - 2]!;
    const ay = LINE[i - 1]!;
    const vx = LINE[i]! - ax;
    const vy = LINE[i + 1]! - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)));
    best = Math.min(best, Math.hypot(ax + vx * t - x, ay + vy * t - y));
  }
  return best;
}

interface Rig {
  s: PassengerStore;
  motion: PaxMotion;
  g: TerminalGrid;
  queuers: number[];
  walkers: number[];
}

/** Queuers on spots of the line starting beyond its open end, and two walkers crossing the hall. */
function rig(): Rig {
  const g = hall();
  const s = new PassengerStore();
  const motion = new PaxMotion(s.cap);
  motion.sync(1, [g]);
  const spots = new Float64Array(QUEUERS * 2);
  lineSpots(LINE, BUSINESS.queueLine.slotM, QUEUERS, spots);
  const queuers: number[] = [];
  const walkers: number[] = [];
  const add = (from: [number, number], to: [number, number], mode: number, i: number): number => {
    const q = i;
    s.claim(q);
    s.mode[q] = mode;
    s.x[q] = s.wx[q] = from[0];
    s.y[q] = s.wy[q] = from[1];
    s.gx[q] = to[0];
    s.gy[q] = to[1];
    s.pgrid[q] = 0;
    s.shown[q] = 1;
    s.speed[q] = SPEED;
    s.seed[q] = Math.imul(i + 1, 2654435761) >>> 0;
    return q;
  };
  for (let i = 0; i < QUEUERS; i++) {
    queuers.push(add([8.25 + (i % 3) * 0.6, 30.25 + Math.floor(i / 3) * 0.7], [spots[2 * i]!, spots[2 * i + 1]!], PAX_MODE.Queued, i));
  }
  walkers.push(add([27.25, 20.25], [3.25, 20.25], PAX_MODE.Walking, QUEUERS));
  walkers.push(add([3.75, 18.25], [26.25, 22.25], PAX_MODE.Walking, QUEUERS + 1));
  return { s, motion, g, queuers, walkers };
}

function advance(r: Rig, from: number, to: number, each?: (tick: number) => void): void {
  for (let t = from; t < to; t++) {
    r.motion.step(t, r.s, [r.g]);
    each?.(t);
  }
}

describe('queue lane following (PX9)', () => {
  it('enters the lane at the mouth sub cell only and follows the polyline from there', () => {
    const r = rig();
    const n = r.motion.nav(0)!;
    const mouth = new Float64Array(2);
    lineMouth(LINE, MOUTH_BACK_M, mouth);
    const mouthCell = navIndex(n, mouth[0]!, mouth[1]!);
    const attached = new Set<number>();
    advance(r, 0, TICKS, () => {
      for (const q of r.queuers) {
        const lane = n.lane[navIndex(n, r.s.x[q]!, r.s.y[q]!)]!;
        if (r.s.qline[q]! < 0) {
          // Not following: on a lane sub cell only on the mouth sub cell.
          if (lane >= 0) expect(navIndex(n, r.s.x[q]!, r.s.y[q]!)).toBe(mouthCell);
          continue;
        }
        if (!attached.has(q)) {
          attached.add(q);
          expect(lineProject(LINE, r.s.x[q]!, r.s.y[q]!)).toBeGreaterThan(lineLength(LINE) - 1);
        }
        expect(offLine(r.s.x[q]!, r.s.y[q]!)).toBeLessThan(EPS);
      }
    });
    expect(attached.size).toBe(QUEUERS);
    for (const q of r.queuers) {
      expect(r.s.qline[q]).toBe(0);
      expect(Math.hypot(r.s.gx[q]! - r.s.x[q]!, r.s.gy[q]! - r.s.y[q]!)).toBeLessThan(0.1);
    }
  });

  it('keeps walkers off every lane sub cell', () => {
    const r = rig();
    const n = r.motion.nav(0)!;
    let onLane = 0;
    advance(r, 0, TICKS, () => {
      for (const q of r.walkers) if (n.lane[navIndex(n, r.s.x[q]!, r.s.y[q]!)]! >= 0) onLane++;
    });
    expect(onLane).toBe(0);
    for (const q of r.walkers) expect(Math.hypot(r.s.gx[q]! - r.s.x[q]!, r.s.gy[q]! - r.s.y[q]!)).toBeLessThan(0.2);
  });

  it('releases a served passenger at the head, and it walks away', () => {
    const r = rig();
    const q = r.queuers[0]!;
    r.s.x[q] = r.s.wx[q] = LINE[0]!;
    r.s.y[q] = r.s.wy[q] = LINE[1]!;
    r.s.gx[q] = LINE[0]!;
    r.s.gy[q] = LINE[1]!;
    advance(r, 0, 20);
    expect(r.s.qline[q]).toBe(0);
    expect(r.s.qs[q]).toBeLessThan(EPS);
    r.s.mode[q] = PAX_MODE.Walking;
    r.s.gx[q] = 30.25;
    r.s.gy[q] = 13.25;
    advance(r, 20, 24);
    expect(r.s.qline[q]).toBe(-1);
    advance(r, 24, 900);
    expect(Math.hypot(r.s.gx[q]! - r.s.x[q]!, r.s.gy[q]! - r.s.y[q]!)).toBeLessThan(0.2);
  });

  it('gives the same hash in two runs', () => {
    const a = rig();
    const b = rig();
    advance(a, 0, TICKS);
    advance(b, 0, TICKS);
    expect(a.s.hash(0)).toBe(b.s.hash(0));
  });

  it('gives the same hash after a save and load at tick 1000', () => {
    const straight = rig();
    advance(straight, 0, TICKS);
    const first = rig();
    advance(first, 0, 1000);
    const loaded = new PassengerStore();
    loaded.loadState(JSON.parse(JSON.stringify(first.s.saveState())));
    for (let q = 0; q < loaded.hi; q++) loaded.speed[q] = SPEED;
    const motion = new PaxMotion(loaded.cap);
    motion.sync(1, [first.g]);
    expect(loaded.hash(0)).toBe(first.s.hash(0));
    for (let t = 1000; t < TICKS; t++) motion.step(t, loaded, [first.g]);
    expect(loaded.hash(0)).toBe(straight.s.hash(0));
  });
});
