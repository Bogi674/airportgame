import type { AirfieldPayload } from './airfield';
import type { TerminalGrid } from './business';
import { standBox } from './clearance';
import type { Pt } from './geom';
import { standSlot } from './standGeom';
import { cornerWorld } from './terminalOps';
import { atan2Det, TWO_PI } from './trig';

/**
 * Flush snapping (owner, 2026-12-02): terminal walls, apron edges, stand boxes and taxiway edges are
 * straight lines the placement tools snap to, so a terminal, an apron and a stand can sit edge to edge
 * whatever grid each one was placed on. The tools call this on pointer moves; the sim never does.
 */

/** A straight edge a placement can sit flush against. */
export interface FlushLine {
  a: Pt;
  b: Pt;
}

/** Two directions count as parallel when they differ by less than this sine (about 1 degree). */
const PARALLEL_SIN = 0.0175;

/** What a snap did on each axis of the frame. */
export interface FlushSnap {
  /** The snapped point. */
  p: Pt;
  /** True when the coordinate along u moved onto a line parallel to v. */
  onU: boolean;
  /** True when the coordinate along v moved onto a line parallel to u. */
  onV: boolean;
}

/** Outer wall runs of a building: every floor cell edge with no floor beyond it, merged into straight runs. */
export function terminalOutline(g: TerminalGrid): FlushLine[] {
  const out: FlushLine[] = [];
  const floorAt = (x: number, y: number): boolean => {
    const ax = x - g.x0;
    const ay = y - g.y0;
    return ax >= 0 && ay >= 0 && ax < g.w && ay < g.h && g.floor[ay * g.w + ax] !== 0;
  };
  // Horizontal runs: the top edge of a floor cell with no floor above, the bottom edge with none below.
  for (const side of [0, 1]) {
    for (let y = g.y0; y < g.y0 + g.h; y++) {
      let start: number | null = null;
      for (let x = g.x0; x <= g.x0 + g.w; x++) {
        const edge = x < g.x0 + g.w && floorAt(x, y) && !floorAt(x, side === 0 ? y - 1 : y + 1);
        if (edge && start === null) start = x;
        if (!edge && start !== null) {
          out.push({ a: cornerWorld(g, start, y + side), b: cornerWorld(g, x, y + side) });
          start = null;
        }
      }
    }
  }
  // Vertical runs: the left edge with no floor to the left, the right edge with none to the right.
  for (const side of [0, 1]) {
    for (let x = g.x0; x < g.x0 + g.w; x++) {
      let start: number | null = null;
      for (let y = g.y0; y <= g.y0 + g.h; y++) {
        const edge = y < g.y0 + g.h && floorAt(x, y) && !floorAt(side === 0 ? x - 1 : x + 1, y);
        if (edge && start === null) start = y;
        if (!edge && start !== null) {
          out.push({ a: cornerWorld(g, x + side, start), b: cornerWorld(g, x + side, y) });
          start = null;
        }
      }
    }
  }
  return out;
}

/** Which kinds of edges a tool snaps to. A tool leaves out the object it is placing. */
export interface FlushSources {
  aprons?: boolean;
  stands?: boolean;
  terminals?: boolean;
  taxiways?: boolean;
}

/** Every flush line of the airfield and the buildings, for the kinds asked for. */
export function flushLines(af: AirfieldPayload, grids: readonly TerminalGrid[], src: FlushSources): FlushLine[] {
  const out: FlushLine[] = [];
  const ring = (pts: readonly Pt[]): void => {
    for (let i = 0; i < pts.length; i++) out.push({ a: pts[i], b: pts[(i + 1) % pts.length] });
  };
  if (src.aprons) for (const a of af.aprons) for (const r of [a.polygon, ...(a.holes ?? [])]) ring(r);
  if (src.stands) {
    for (const s of af.stands) {
      const slot = standSlot(s.size);
      if (slot) ring(standBox(s, slot));
    }
  }
  if (src.terminals) for (const g of grids) if (g.level === 0) out.push(...terminalOutline(g));
  if (src.taxiways) {
    for (const t of af.taxiways) {
      for (let i = 1; i < t.points.length; i++) {
        const a = t.points[i - 1];
        const b = t.points[i];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len === 0) continue;
        const nx = (-(b.y - a.y) / len) * (t.widthM / 2);
        const ny = ((b.x - a.x) / len) * (t.widthM / 2);
        out.push({ a: { x: a.x + nx, y: a.y + ny }, b: { x: b.x + nx, y: b.y + ny } });
        out.push({ a: { x: a.x - nx, y: a.y - ny }, b: { x: b.x - nx, y: b.y - ny } });
      }
    }
  }
  return out;
}

/**
 * Snaps the point in the frame (u, v): each axis moves onto the nearest line parallel to the other
 * axis within `tol`, provided the point lies beside that line (within `tol` past its ends). The two
 * axes snap independently, so a corner can meet two walls at once.
 */
export function flushSnap(p: Pt, u: Pt, v: Pt, lines: readonly FlushLine[], tol: number): FlushSnap {
  const pu = p.x * u.x + p.y * u.y;
  const pv = p.x * v.x + p.y * v.y;
  let bu = pu;
  let bv = pv;
  let du = tol;
  let dv = tol;
  for (const l of lines) {
    const dx = l.b.x - l.a.x;
    const dy = l.b.y - l.a.y;
    const len = Math.hypot(dx, dy);
    if (len === 0) continue;
    const au = l.a.x * u.x + l.a.y * u.y;
    const av = l.a.x * v.x + l.a.y * v.y;
    const bu2 = l.b.x * u.x + l.b.y * u.y;
    const bv2 = l.b.x * v.x + l.b.y * v.y;
    if (Math.abs(av - bv2) / len < PARALLEL_SIN) {
      // Parallel to u: its v coordinate is a candidate while p lies within its u extent.
      if (pu < Math.min(au, bu2) - tol || pu > Math.max(au, bu2) + tol) continue;
      const lv = (av + bv2) / 2;
      const d = Math.abs(lv - pv);
      if (d < dv) {
        dv = d;
        bv = lv;
      }
    } else if (Math.abs(au - bu2) / len < PARALLEL_SIN) {
      if (pv < Math.min(av, bv2) - tol || pv > Math.max(av, bv2) + tol) continue;
      const lu = (au + bu2) / 2;
      const d = Math.abs(lu - pu);
      if (d < du) {
        du = d;
        bu = lu;
      }
    }
  }
  return { p: { x: u.x * bu + v.x * bv, y: u.y * bu + v.y * bv }, onU: du < tol, onV: dv < tol };
}

/**
 * Compass heading in whole degrees of the flush line nearest to p within `tol`, turned by quarter
 * turns to the one closest to `preferDeg`, or null when no line is that close. A new terminal squares
 * up with the apron edge or stand it is placed against this way.
 */
export function nearestLineHeading(p: Pt, lines: readonly FlushLine[], tol: number, preferDeg: number): number | null {
  let best = tol;
  let heading: number | null = null;
  for (const l of lines) {
    const dx = l.b.x - l.a.x;
    const dy = l.b.y - l.a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const t = Math.max(0, Math.min(1, ((p.x - l.a.x) * dx + (p.y - l.a.y) * dy) / len2));
    const d = Math.hypot(p.x - (l.a.x + dx * t), p.y - (l.a.y + dy * t));
    if (d >= best) continue;
    best = d;
    heading = (atan2Det(dx, -dy) * 360) / TWO_PI;
  }
  if (heading === null) return null;
  let h = heading;
  let bestDiff = Infinity;
  for (let k = 0; k < 4; k++) {
    const cand = heading + k * 90;
    const diff = Math.abs(((cand - preferDeg + 540) % 360) - 180);
    if (diff < bestDiff) {
      bestDiff = diff;
      h = cand;
    }
  }
  return ((Math.round(h) % 360) + 360) % 360;
}
