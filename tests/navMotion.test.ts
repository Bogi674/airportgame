import { describe, expect, it } from 'vitest';
import { PROFILES } from '@data/index';
import type { TerminalGrid } from '@shared/business';
import { PAX_MODE, PassengerStore } from '@sim/passengers/passengers';
import { PaxMotion } from '@sim/passengers/paxMotion';
import { NAV, buildNavGrid, navIndex, type NavGrid } from '@sim/terminal/navGrid';
import { cellIndex } from '@shared/terminalOps';
import { grid, put, wall } from './zoningGrid';

const MOTION = PROFILES.paxMotion;
const TICKS = 2000;
const STEP_M = 0.5;
/** Float32 position storage rounds to about 1e-5 m at these coordinates. */
const EPS = 1e-4;

interface Walker {
  from: [number, number];
  to: [number, number];
}

interface Run {
  s: PassengerStore;
  n: NavGrid;
  ids: number[];
}

/** Starts the walkers on grid g and calls `each` after every tick of PaxMotion.step. */
function simulate(g: TerminalGrid, walkers: Walker[], each: (run: Run, tick: number) => void, ticks = TICKS): Run {
  const s = new PassengerStore();
  const motion = new PaxMotion(s.cap);
  motion.sync(1, [g]);
  const n = motion.nav(0)!;
  const ids: number[] = [];
  walkers.forEach((w, i) => {
    const q = i;
    s.claim(q);
    ids.push(q);
    s.mode[q] = PAX_MODE.Walking;
    s.x[q] = s.wx[q] = w.from[0];
    s.y[q] = s.wy[q] = w.from[1];
    s.gx[q] = w.to[0];
    s.gy[q] = w.to[1];
    s.pgrid[q] = 0;
    s.shown[q] = 1;
    s.speed[q] = 1.2;
    s.seed[q] = Math.imul(i + 1, 2654435761) >>> 0;
  });
  const run = { s, n, ids };
  for (let t = 0; t < ticks; t++) {
    motion.step(t, s, [g]);
    each(run, t);
  }
  return run;
}

/** Distance of walker q from its goal, in meters. */
function gap(s: PassengerStore, q: number): number {
  return Math.hypot(s.gx[q]! - s.x[q]!, s.gy[q]! - s.y[q]!);
}

/** The sub cell that walker q stands on. */
function at(run: Run, q: number): number {
  return navIndex(run.n, run.s.x[q]!, run.s.y[q]!);
}

/** A room with a row of check in desks across the middle. */
function deskRoom(): TerminalGrid {
  const g = grid(40, 40);
  for (let x = 10; x <= 24; x += 2) put(g, 'checkIn', x, 20, 0, 1);
  return g;
}

describe('walking on the navigation grid', () => {
  it('walks around a row of check in desks and never stands on a hard sub cell', () => {
    const g = deskRoom();
    expect(buildNavGrid(g).kind.includes(NAV.Hard)).toBe(true);
    const walkers: Walker[] = [
      { from: [30.25, 60.25], to: [30.25, 20.25] },
      { from: [40.25, 62.25], to: [40.25, 10.25] },
      { from: [60.25, 10.25], to: [32.25, 66.25] },
    ];
    const run = simulate(g, walkers, (r) => {
      for (const q of r.ids) expect(r.n.kind[at(r, q)]).not.toBe(NAV.Hard);
    });
    for (const q of run.ids) expect(gap(run.s, q)).toBeLessThan(0.2);
  });

  it('never stands on a lane sub cell while crossing a drawn queue line', () => {
    const g = grid(20, 20);
    g.queueLines.push({ pts: [20, 10, 20, 30], cost: 0 });
    const walkers: Walker[] = [
      { from: [14.25, 20.25], to: [26.25, 20.25] },
      { from: [26.75, 18.25], to: [12.25, 22.25] },
    ];
    let lane = 0;
    const run = simulate(g, walkers, (r) => {
      for (const q of r.ids) {
        const s = at(r, q);
        if (r.n.lane[s]! >= 0) lane++;
      }
    });
    expect(lane).toBe(0);
    for (const q of run.ids) expect(gap(run.s, q)).toBeLessThan(0.2);
  });

  it('crosses a security lane over its walk mask only, never a hard sub cell', () => {
    const g = grid(40, 40);
    put(g, 'security', 16, 16, 0);
    const probe = buildNavGrid(g);
    const anchor = cellIndex(g, 16, 16);
    let exit = -1;
    for (let s = 0; s < probe.owner.length && exit < 0; s++) if (probe.owner[s] === anchor) exit = s;
    expect(exit).toBeGreaterThanOrEqual(0);
    const ex = (exit % probe.w) + probe.x0;
    const ey = (exit - (exit % probe.w)) / probe.w + probe.y0;
    const exitAt: [number, number] = [(ex + 0.5) * STEP_M, (ey + 0.5) * STEP_M];
    let inMask = 0;
    const through = simulate(g, [{ from: [exitAt[0], 52.25], to: exitAt }], (r) => {
      for (const q of r.ids) {
        const s = at(r, q);
        expect(r.n.kind[s]).not.toBe(NAV.Hard);
        if (r.n.owner[s]! >= 0) inMask++;
      }
    });
    expect(inMask).toBeGreaterThan(0);
    expect(gap(through.s, through.ids[0]!)).toBeLessThan(0.2);
    // A goal beyond the lane is reached through the mask only, never over a hard sub cell.
    let beyond = 0;
    const past = simulate(g, [{ from: [exitAt[0], 52.25], to: [exitAt[0], 28.25] }], (r) => {
      for (const q of r.ids) {
        const s = at(r, q);
        expect(r.n.kind[s]).not.toBe(NAV.Hard);
        if (r.n.owner[s]! >= 0) beyond++;
      }
    });
    expect(beyond).toBeGreaterThan(0);
    expect(gap(past.s, past.ids[0]!)).toBeLessThan(0.2);
  });

  it('keeps every walker a body radius from the hard sub cell it faces', () => {
    const g = deskRoom();
    const r = MOTION.bodyRadiusM - EPS;
    let near = 0;
    simulate(g, [
      { from: [30.25, 60.25], to: [30.25, 20.25] },
      { from: [24.25, 62.25], to: [24.25, 10.25] },
      { from: [60.25, 10.25], to: [32.25, 66.25] },
    ], (run) => {
      const n = run.n;
      for (const q of run.ids) {
        const x = run.s.x[q]!;
        const y = run.s.y[q]!;
        const c = at(run, q);
        if (c === navIndex(n, run.s.gx[q]!, run.s.gy[q]!)) continue;
        const sx = c % n.w;
        const sy = (c - sx) / n.w;
        const left = (n.x0 + sx) * STEP_M;
        const top = (n.y0 + sy) * STEP_M;
        const faces: [number, number, number][] = [
          [-1, 0, x - left],
          [1, 0, left + STEP_M - x],
          [0, -1, y - top],
          [0, 1, top + STEP_M - y],
        ];
        for (const [dx, dy, dist] of faces) {
          const m = (sy + dy) * n.w + sx + dx;
          if (sx + dx < 0 || sy + dy < 0 || sx + dx >= n.w || sy + dy >= n.h || n.kind[m] !== NAV.Hard) continue;
          near++;
          expect(dist).toBeGreaterThanOrEqual(r);
        }
      }
    });
    expect(near).toBeGreaterThan(0);
  });

  it('gives identical positions for two runs', () => {
    const walkers: Walker[] = [
      { from: [30.25, 60.25], to: [30.25, 20.25] },
      { from: [40.25, 62.25], to: [40.25, 10.25] },
      { from: [60.25, 10.25], to: [32.25, 66.25] },
      { from: [32.25, 62.25], to: [50.25, 10.25] },
    ];
    const a = simulate(deskRoom(), walkers, () => undefined);
    const b = simulate(deskRoom(), walkers, () => undefined);
    expect(Array.from(b.s.x.subarray(0, b.s.hi))).toEqual(Array.from(a.s.x.subarray(0, a.s.hi)));
    expect(Array.from(b.s.y.subarray(0, b.s.hi))).toEqual(Array.from(a.s.y.subarray(0, a.s.hi)));
  });

  it('reaches a seat goal inside each of two bench props without entering another prop', () => {
    const g = grid(40, 40);
    g.props.push({ asset: 'bench.beam3', x: 20, y: 20, rot: 0 });
    g.props.push({ asset: 'bench.beam3', x: 20, y: 24, rot: 0 });
    const probe = buildNavGrid(g);
    const middle = (owner: number): [number, number] => {
      const subs: number[] = [];
      for (let s = 0; s < probe.owner.length; s++) if (probe.owner[s] === owner && probe.kind[s] === NAV.Prop) subs.push(s);
      expect(subs.length).toBeGreaterThan(2);
      const c = subs[Math.floor(subs.length / 2)]!;
      const sx = c % probe.w;
      return [(probe.x0 + sx + 0.5) * STEP_M, (probe.y0 + (c - sx) / probe.w + 0.5) * STEP_M];
    };
    const bench = middle(-2);
    const seat = middle(-3);
    const walkers: Walker[] = [
      { from: [bench[0], bench[1] + 12], to: bench },
      { from: [seat[0] - 12, seat[1] + 8], to: seat },
    ];
    const run = simulate(g, walkers, (r) => {
      r.ids.forEach((q, i) => {
        const s = at(r, q);
        if (r.n.kind[s] !== NAV.Prop) return;
        const goal = navIndex(r.n, r.s.gx[q]!, r.s.gy[q]!);
        expect(r.n.owner[s], `walker ${i}`).toBe(r.n.owner[goal]);
      });
    });
    for (const q of run.ids) expect(gap(run.s, q)).toBeLessThan(0.2);
  });

  it('brings walkers 40 m and 10 m from a goal outside and inside its flow field window', () => {
    const g = grid(60, 60);
    for (let x = 10; x <= 24; x += 2) put(g, 'checkIn', x, 24, 0, 1);
    const walkers: Walker[] = [
      { from: [60.25, 20.25], to: [60.25, 60.25] },
      { from: [60.25, 70.25], to: [60.25, 60.25] },
      { from: [40.25, 62.25], to: [30.25, 40.25] },
    ];
    const run = simulate(g, walkers, () => undefined, 4000);
    // Walkers sharing a goal keep their separation, so only one stands on the spot.
    run.ids.forEach((q, i) => {
      const shared = walkers.some((w, j) => j !== i && w.to[0] === walkers[i]!.to[0] && w.to[1] === walkers[i]!.to[1]);
      expect(gap(run.s, q), `walker ${q}`).toBeLessThan(shared ? MOTION.settleDwellM + 0.05 : 0.2);
    });
  });

  it('walks round the end of a wall when the only detour leaves the span of the goal field', () => {
    // The wall ends 60 m east of the walker, past the 32 m span around the goal, so only the field over the whole grid leads round it.
    const g = grid(60, 60);
    for (let x = 0; x < 55; x++) wall(g, true, x, 20, 1);
    const run = simulate(g, [{ from: [50.25, 30.25], to: [50.25, 50.25] }], () => undefined, 2400);
    const q = run.ids[0]!;
    expect(Math.hypot(run.s.x[q]! - 50.25, run.s.y[q]! - 50.25)).toBeLessThan(1);
  });
});
