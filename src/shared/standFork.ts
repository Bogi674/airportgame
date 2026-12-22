import { AIRFIELD, STAND_PLACEMENT, STAND_SIZES } from '@data/index';
import { compassVector, type CodeLetter, type Stand, type Taxiway } from './airfield';
import { closestOnSegment, segmentIntersection, type Pt } from './geom';
import { atan2Det } from './trig';
import { standSlot } from './standGeom';
import { arcPoints, fillet, roundCornersDetailed, wrapAngle, type BendArc } from './pavement/fillet';

/**
 * Stand lead in and push back fork (docs/DESIGN_REVISION_2.md section 1). The stand centerline runs
 * from the stop point back to the fork point F, at the fork radius D from the taxilane centerline.
 * Two arcs of radius D leave F and join the taxilane centerline tangentially, one each way. Nothing
 * crosses the taxilane. The sim drives these lines and the painter draws them, so both always agree.
 */

/** How far back from the stand the lead in looks for a taxilane centerline. */
export const REACH_M = 260;
/** The fork keeps this share of the stand to taxilane distance at most, so it stays between them. */
const MAX_FORK_SHARE = 0.7;
/** Push back continues this far along the taxilane past the arc (docs/DESIGN_REVISION_2.md section 1). */
export const PUSHBACK_EXTENSION_M = 28;
const ARC_STEP_M = 1;
/** Bends tighter than the half width plus this cannot be laid, as in `buildNode` (`pavement.ts`). */
const MIN_RADIUS_MARGIN_M = 0.5;
/** On a bend the fork radius shrinks by this factor per try until both arcs meet the curve inside the bend. */
const BEND_RADIUS_SHRINK = 0.85;
const BEND_RADIUS_TRIES = 12;
/** The fork radius never shrinks below this on a bend, in meters. */
const BEND_MIN_RADIUS_M = 3;

export interface StandFork {
  /** Index in the lines the fork was found on: the lead in taxiway. */
  lane: number;
  /** Where the stand axis meets the taxilane centerline. */
  hit: Pt;
  /** Unit vector from the taxilane toward the stand. */
  axis: Pt;
  /** Fork point on the stand centerline. */
  fork: Pt;
  radius: number;
  /** Arc points from the fork to the taxilane, left then right as seen from the parked aircraft. */
  arcs: [Pt[], Pt[]];
  /** Unit direction along the taxilane away from the fork, at each arc end, left then right. */
  away: [Pt, Pt];
  /** True when the lead in joins the taxilane on a bend and the arcs meet the bend circle. */
  bend: boolean;
}

export interface Polyline {
  pts: readonly Pt[];
  /** Circles of the bends already rounded into `pts`, so a lead in can follow the curve. */
  arcs?: readonly BendArc[];
}

/** The centerline bend radius of a taxiway of this code and width, or 0 when the pavement draws a sharp corner. */
export function taxiBendRadius(code: CodeLetter, widthM: number): number {
  const r = AIRFIELD.codes[code].turnRadiusM;
  return r < widthM / 2 + MIN_RADIUS_MARGIN_M ? 0 : r;
}

/** A taxilane centerline with its bends rounded the way the taxi network drives them. */
export function taxiLane(pts: readonly Pt[], turnR: number): Polyline {
  if (turnR <= 0 || pts.length < 3) return { pts };
  const r = roundCornersDetailed(pts, turnR, ARC_STEP_M);
  return { pts: r.pts, arcs: r.arcs };
}

/** A line end or vertex of another taxiway this close to a bend vertex joins it through `snapEnds` in the taxi network. */
export const SNAP_M = 7;

/** A taxiway centerline and the bend radius the taxi network rounds it with. */
export interface LaneInput {
  pts: readonly Pt[];
  turnR: number;
}

type ForkStand = Pick<Stand, 'x' | 'y' | 'headingDeg' | 'size' | 'type'>;

/**
 * The lines stand forks are built on, one per input. A lane that carries a fork on a bend is rounded up
 * front, so the fork meets the curve. That drops the bend vertices, so it is only done when no other
 * lane has a vertex within SNAP_M of one of them (a branch ending on the bend vertex would lose its
 * join). Otherwise the lane stays raw, keeps its bend radius for the network, and its stands use the
 * straight tangent fork. `upfront` flags the lanes the network must replace by the rounded points.
 */
export function chooseLanes(inputs: readonly LaneInput[], stands: readonly ForkStand[]): { lanes: Polyline[]; upfront: boolean[] } {
  const views = inputs.map((i) => taxiLane(i.pts, i.turnR));
  const bendLanes = new Set<number>();
  const first = standForks(stands, views);
  stands.forEach((s, idx) => {
    const f = first[idx];
    if (!f) return;
    if (f.bend) bendLanes.add(f.lane);
    const out = standLeadOut(s, views);
    if (out?.bend) bendLanes.add(out.lane);
  });
  const blocked = (li: number): boolean => {
    const pts = inputs[li].pts;
    for (let i = 1; i < pts.length - 1; i++) {
      for (let lj = 0; lj < inputs.length; lj++) {
        if (lj === li) continue;
        for (const q of inputs[lj].pts) if (Math.hypot(q.x - pts[i].x, q.y - pts[i].y) < SNAP_M) return true;
      }
    }
    return false;
  };
  const upfront = inputs.map((_, li) => bendLanes.has(li) && !blocked(li));
  const lanes = inputs.map((inp, li) => (bendLanes.has(li) && !upfront[li] ? { pts: inp.pts } : views[li]));
  return { lanes, upfront };
}

/** The lanes of taxiways for a list of stands, uncached: for the sim, which must not depend on cache state. */
export function chooseTaxiLanes(taxiways: readonly Taxiway[], stands: readonly ForkStand[]): Polyline[] {
  return chooseLanes(taxiways.map((t) => ({ pts: t.points, turnR: taxiBendRadius(t.code, t.widthM) })), stands).lanes;
}

const laneCache = new WeakMap<object, WeakMap<object, Polyline[]>>();

/** Lanes of an airfield's taxiways for a list of stands, cached per pair of lists. */
export function taxiLanes(taxiways: readonly Taxiway[], stands: readonly ForkStand[]): Polyline[] {
  let byStands = laneCache.get(taxiways);
  if (!byStands) {
    byStands = new WeakMap();
    laneCache.set(taxiways, byStands);
  }
  let lanes = byStands.get(stands);
  if (!lanes) {
    lanes = chooseTaxiLanes(taxiways, stands);
    byStands.set(stands, lanes);
  }
  return lanes;
}

interface BendSide {
  pts: Pt[];
  td: number;
  away: Pt;
}

/**
 * One fork arc on a bend. Its circle of radius `d` touches the stand axis at the fork point F, a distance
 * s from the hit, and touches the bend circle (center O, radius R): outside it when the stand is on the
 * outer side of the bend, inside it when the stand is on the inner side. With c = hit + axis s + n d this
 * gives |c - O| = k, a quadratic in s. The arc ends where the circles touch, on the bend circle inside
 * the rounded span. Null when no such arc exists.
 */
function bendSide(hit: Pt, axis: Pt, dist: number, arc: BendArc, ends: readonly [Pt, Pt], dir: Pt, d: number): BendSide | null {
  let nx = -axis.y;
  let ny = axis.x;
  if (nx * dir.x + ny * dir.y < 0) {
    nx = -nx;
    ny = -ny;
  }
  const inner = (arc.cx - hit.x) * axis.x + (arc.cy - hit.y) * axis.y > 0;
  const k = inner ? Math.abs(arc.r - d) : arc.r + d;
  const wx = hit.x + nx * d - arc.cx;
  const wy = hit.y + ny * d - arc.cy;
  const b = wx * axis.x + wy * axis.y;
  const disc = b * b - (wx * wx + wy * wy - k * k);
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const phiHit = atan2Det(hit.y - arc.cy, hit.x - arc.cx);
  const orient = (hit.x - arc.cx) * dir.y - (hit.y - arc.cy) * dir.x >= 0 ? 1 : -1;
  const ahead = (p: Pt): number => wrapAngle((atan2Det(p.y - arc.cy, p.x - arc.cx) - phiHit) * orient);
  // Angle from the hit to the end of the rounded span in the direction of travel.
  const limit = Math.min(ahead(ends[0]), ahead(ends[1]));
  for (const s of [-b - root, -b + root]) {
    if (s <= 0 || s >= dist) continue;
    const cx = hit.x + axis.x * s + nx * d;
    const cy = hit.y + axis.y * s + ny * d;
    const toO = Math.hypot(arc.cx - cx, arc.cy - cy);
    if (toO < 1e-9) continue;
    const sign = !inner || d > arc.r ? 1 : -1;
    const t = { x: cx + (sign * (arc.cx - cx) * d) / toO, y: cy + (sign * (arc.cy - cy) * d) / toO };
    const delta = ahead(t);
    if (delta < 1e-6 || delta > limit) continue;
    const a0 = atan2Det(hit.y + axis.y * s - cy, hit.x + axis.x * s - cx);
    const a1 = atan2Det(t.y - cy, t.x - cx);
    const turn = -axis.x * dir.y + axis.y * dir.x >= 0 ? 1 : -1;
    const sweep = turn * wrapAngle((a1 - a0) * turn);
    const rx = (t.x - arc.cx) / arc.r;
    const ry = (t.y - arc.cy) / arc.r;
    return { pts: arcPoints(cx, cy, d, a0, sweep, ARC_STEP_M), td: s, away: { x: -ry * orient, y: rx * orient } };
  }
  return null;
}

/** The fork of a stand on the nearest taxilane behind it, or null when no taxilane is behind the stand. */
export function standFork(s: Pick<Stand, 'x' | 'y' | 'headingDeg' | 'size'>, lines: readonly Polyline[], reachM = REACH_M): StandFork | null {
  const back = compassVector((s.headingDeg + 180) % 360);
  let bestT = Infinity;
  let tx = 0;
  let ty = 0;
  let lane = -1;
  let laneSeg = -1;
  for (let li = 0; li < lines.length; li++) {
    const l = lines[li];
    for (let i = 1; i < l.pts.length; i++) {
      const a = l.pts[i - 1];
      const b = l.pts[i];
      const t = segmentIntersection(s.x, s.y, s.x + back.x * reachM, s.y + back.y * reachM, a.x, a.y, b.x, b.y);
      if (t < 0 || t >= bestT) continue;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len === 0) continue;
      bestT = t;
      tx = (b.x - a.x) / len;
      ty = (b.y - a.y) / len;
      lane = li;
      laneSeg = i;
    }
  }
  if (bestT === Infinity) return null;
  const dist = reachM * bestT;
  const hit = { x: s.x + back.x * dist, y: s.y + back.y * dist };
  const axis = { x: -back.x, y: -back.y };
  const radius = Math.min(STAND_SIZES[s.size].forkRadiusM, dist * MAX_FORK_SHARE);
  const aAxis = atan2Det(axis.y, axis.x);
  // Left of the parked aircraft, which faces along the axis, in screen axes (y down).
  const left = { x: axis.y, y: -axis.x };
  const laneLine = lines[lane];
  const bendArc = laneLine.arcs?.find((a) => a.first <= laneSeg - 1 && laneSeg <= a.last);
  const sideL = tx * left.x + ty * left.y >= 0 ? 1 : -1;
  if (bendArc) {
    const ends: [Pt, Pt] = [laneLine.pts[bendArc.first], laneLine.pts[bendArc.last]];
    const dirL = { x: tx * sideL, y: ty * sideL };
    const dirR = { x: -dirL.x, y: -dirL.y };
    for (let tryNo = 0, d = radius; tryNo < BEND_RADIUS_TRIES && d >= BEND_MIN_RADIUS_M; tryNo++, d *= BEND_RADIUS_SHRINK) {
      const l = bendSide(hit, axis, dist, bendArc, ends, dirL, d);
      const r = bendSide(hit, axis, dist, bendArc, ends, dirR, d);
      if (!l || !r) continue;
      const forkAt = Math.max(l.td, r.td);
      const fork = { x: hit.x + axis.x * forkAt, y: hit.y + axis.y * forkAt };
      const stem = (a: BendSide): Pt[] => (a.td < forkAt - 1e-6 ? [fork, ...a.pts] : a.pts);
      return { lane, hit, axis, fork, radius: d, arcs: [stem(l), stem(r)], away: [l.away, r.away], bend: true };
    }
  }
  const arcFor = (dirX: number, dirY: number): { pts: Pt[]; td: number } => {
    const aDir = atan2Det(dirY, dirX);
    const ccw = wrapAngle(aDir - aAxis) < Math.PI;
    const f = ccw ? fillet(hit.x, hit.y, aAxis, aDir, 0, radius) : fillet(hit.x, hit.y, aDir, aAxis, 0, radius);
    if (!f) return { pts: [hit], td: 0 };
    const pts = arcPoints(f.cx, f.cy, f.r, f.a0, f.sweep, ARC_STEP_M);
    // Start at the stand centerline, end on the taxilane.
    return { pts: ccw ? pts : pts.reverse(), td: f.td };
  };
  const l = arcFor(tx * sideL, ty * sideL);
  const r = arcFor(-tx * sideL, -ty * sideL);
  const forkDist = Math.max(l.td, r.td);
  const fork = { x: hit.x + axis.x * forkDist, y: hit.y + axis.y * forkDist };
  // A shorter arc runs straight on along the axis to the common fork point.
  const withStem = (arc: { pts: Pt[]; td: number }): Pt[] => (arc.td < forkDist - 1e-6 ? [fork, ...arc.pts] : arc.pts);
  return {
    lane,
    hit,
    axis,
    fork,
    radius,
    arcs: [withStem(l), withStem(r)],
    away: [
      { x: tx * sideL, y: ty * sideL },
      { x: -tx * sideL, y: -ty * sideL },
    ],
    bend: false,
  };
}

/**
 * Lead out of a pass through stand (T72): the fork on the nearest centerline ahead of the nose, within
 * the lead in reach of the slot's nose edge, mirrored from the lead in fork. Its arcs run from the fork to
 * the centerline, the way a departing aircraft drives. Null for other stand types or with no centerline
 * ahead beyond the nose edge, in which case the stand departs by push back.
 */
export function standLeadOut(s: Pick<Stand, 'x' | 'y' | 'headingDeg' | 'size' | 'type'>, lines: readonly Polyline[]): StandFork | null {
  if (s.type !== 'through') return null;
  const slot = standSlot(s.size);
  if (!slot) return null;
  const f = standFork({ x: s.x, y: s.y, headingDeg: (s.headingDeg + 180) % 360, size: s.size }, lines, slot.far + STAND_PLACEMENT.leadInReachM);
  if (!f || Math.hypot(f.hit.x - s.x, f.hit.y - s.y) <= slot.far) return null;
  return f;
}

/** Ids of the taxiways a stand leads into: the lead in, and the lead out of a pass through stand. */
export function standLeadTaxiways(s: Pick<Stand, 'x' | 'y' | 'headingDeg' | 'size' | 'type'>, taxiways: readonly Taxiway[], lines: readonly Polyline[]): number[] {
  const out: number[] = [];
  const fork = standFork(s, lines);
  if (fork) out.push(taxiways[fork.lane].id);
  const lead = fork ? standLeadOut(s, lines) : null;
  if (lead) out.push(taxiways[lead.lane].id);
  return out;
}

/** Nearest point on any polyline within reach, for stands with no taxilane straight behind them. */
export function nearestOnLines(p: Pt, lines: readonly Polyline[], reach: number): Pt | null {
  let best = reach;
  let hit: Pt | null = null;
  const c = { x: 0, y: 0, t: 0 };
  for (const l of lines) {
    for (let i = 1; i < l.pts.length; i++) {
      closestOnSegment(p.x, p.y, l.pts[i - 1].x, l.pts[i - 1].y, l.pts[i].x, l.pts[i].y, c);
      const d = Math.hypot(p.x - c.x, p.y - c.y);
      if (d < best) {
        best = d;
        hit = { x: c.x, y: c.y };
      }
    }
  }
  return hit;
}

/** Facing fork ends of neighbouring stands closer than this share one point on the taxilane. */
const SHARE_M = 8;

/**
 * Forks of all stands, where the facing arc ends of neighbouring stands that land close together on
 * the taxilane meet in one shared point (docs/DESIGN_REVISION_2.md section 1: adjacent forks share
 * where they meet). Each arc is trimmed to the shared point; the arcs lie within a few centimeters of
 * the taxilane there, so the curve keeps its look.
 */
export function standForks(stands: readonly Pick<Stand, 'x' | 'y' | 'headingDeg' | 'size'>[], lines: readonly Polyline[]): (StandFork | null)[] {
  const forks = stands.map((s) => standFork(s, lines));
  const ends: { f: StandFork; side: 0 | 1 }[] = [];
  for (const f of forks) if (f) for (const side of [0, 1] as const) ends.push({ f, side });
  const used = new Set<string>();
  for (let a = 0; a < ends.length; a++) {
    for (let b = a + 1; b < ends.length; b++) {
      const p = ends[a];
      const q = ends[b];
      if (p.f === q.f) continue;
      const ka = `${a}`;
      const kb = `${b}`;
      if (used.has(ka) || used.has(kb)) continue;
      const pe = p.f.arcs[p.side][p.f.arcs[p.side].length - 1];
      const qe = q.f.arcs[q.side][q.f.arcs[q.side].length - 1];
      const ap = p.f.away[p.side];
      const aq = q.f.away[q.side];
      if (Math.hypot(pe.x - qe.x, pe.y - qe.y) > SHARE_M || ap.x * aq.x + ap.y * aq.y > -0.9) continue;
      const mid = { x: (pe.x + qe.x) / 2, y: (pe.y + qe.y) / 2 };
      trimTo(p.f.arcs[p.side], mid, ap);
      trimTo(q.f.arcs[q.side], mid, aq);
      used.add(ka);
      used.add(kb);
    }
  }
  return forks;
}

/** Ends an arc at `mid`, dropping the points that lie beyond it in the direction `away`. */
function trimTo(arc: Pt[], mid: Pt, away: Pt): void {
  while (arc.length > 2) {
    const p = arc[arc.length - 1];
    if ((p.x - mid.x) * away.x + (p.y - mid.y) * away.y > 0) arc.pop();
    else break;
  }
  const last = arc[arc.length - 1];
  if ((mid.x - last.x) * away.x + (mid.y - last.y) * away.y > 0.05) arc.push(mid);
  else arc[arc.length - 1] = mid;
}
