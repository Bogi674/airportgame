import { GROUND, PAINT } from '@data/index';
import type { AirfieldPayload } from './airfield';
import { closestOnSegment, type Pt } from './geom';
import { arcPoints, fillet, roundCornersDetailed, wrapAngle } from './pavement/fillet';
import { buildingDoor, buildRoadGraph } from './roadGraph';
import { atan2Det, cosLut, PI, sinLut } from './trig';

/**
 * Pure paint geometry of drawn service roads (T104). Travel direction t, right normal (-t.y, t.x),
 * positive offsets lie to the right, the same convention as lanePolyline in roadGraph.ts.
 */

/** Runs shorter than this are dropped, in meters. */
const MIN_RUN_M = 0.05;
/** A road end this close to a building door counts as the door, in meters. */
const DOOR_NEAR_M = 1;
/** Step of the bend arcs, in meters. */
const ARC_STEP_M = 0.5;
/** A road end this close to a junction node starts or stops there, in meters. */
const END_NEAR_M = 1;
/** Two roads meeting with a turn above this are a junction even with two legs, in radians. */
const MIN_TURN_RAD = (10 * PI) / 180;
/** Kerbs need a sector narrower than a straight line by at least this, in radians. */
const STRAIGHT_SECTOR_RAD = 0.05;
/** Start of the give way bar from the road middle, in meters. */
const GIVE_WAY_BAR_INNER_M = 0.2;

export interface RoadLine {
  pts: Pt[];
  /** Cumulative arc length at every point, starting at 0. */
  cum: number[];
}

export interface RoadArrow {
  x: number;
  y: number;
  /** Unit vector the arrow points along. */
  ux: number;
  uy: number;
}

export interface RoadPaintGeom {
  surfaces: Pt[][];
  edgeLines: Pt[][];
  centerLines: Pt[][];
  arrows: RoadArrow[];
  zebras: Pt[][];
  fills: Pt[][];
  kerbLines: Pt[][];
  giveWays: { bar: [Pt, Pt]; tri: Pt[] }[];
}

export interface RoadJunction {
  x: number;
  y: number;
  /** Legs sorted by angle, ascending. `ends` is true when the leg's road starts or stops at the node. */
  legs: { ux: number; uy: number; road: number; ends: boolean; giveWay: boolean }[];
  fill: Pt[];
  kerbLines: Pt[][];
}

/** A junction with the length each leg's kerbs take off its two sides, for the paint cuts. */
interface JunctionDetail extends RoadJunction {
  /** Kerb length along the leg on its positive rotation side (normal (-uy, ux)), 0 when none. */
  posLen: number[];
  /** Same on the negative side (normal (uy, -ux)). */
  negLen: number[];
}

type Interval = [number, number];

/** A drawn road with its bends rounded by the bend radius, with arc lengths. */
export function roundedRoad(points: readonly Pt[]): RoadLine {
  const pts = roundCornersDetailed(points, GROUND.road.bendRadiusM, ARC_STEP_M).pts;
  const cum: number[] = [];
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    cum.push(s);
  }
  return { pts, cum };
}

function segmentNormal(a: Pt, b: Pt): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: -dy / len, y: dx / len };
}

/** Right normal at every point: the normalized sum of the normals of the adjacent segments. */
function pointNormals(pts: readonly Pt[]): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = segmentNormal(pts[Math.max(0, i - 1)], pts[Math.max(1, i)]);
    const b = segmentNormal(pts[Math.min(i, pts.length - 2)], pts[Math.min(i + 1, pts.length - 1)]);
    const nx = a.x + b.x;
    const ny = a.y + b.y;
    const len = Math.hypot(nx, ny) || 1;
    out.push({ x: nx / len, y: ny / len });
  }
  return out;
}

/** The line moved d meters to its right (left when negative). */
export function offsetRoad(line: RoadLine, d: number): Pt[] {
  if (line.pts.length < 2) return line.pts.map((p) => ({ x: p.x, y: p.y }));
  const n = pointNormals(line.pts);
  return line.pts.map((p, i) => ({ x: p.x + n[i].x * d, y: p.y + n[i].y * d }));
}

function segmentAt(cum: readonly number[], s: number): number {
  let i = 0;
  while (i < cum.length - 2 && cum[i + 1] < s) i++;
  return i;
}

function pointAt(pts: readonly Pt[], cum: readonly number[], s: number): Pt {
  const i = segmentAt(cum, s);
  const span = cum[i + 1] - cum[i];
  const t = span > 0 ? Math.min(1, Math.max(0, (s - cum[i]) / span)) : 0;
  return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, y: pts[i].y + (pts[i + 1].y - pts[i].y) * t };
}

function tangentAt(pts: readonly Pt[], cum: readonly number[], s: number): Pt {
  const i = segmentAt(cum, s);
  const dx = pts[i + 1].x - pts[i].x;
  const dy = pts[i + 1].y - pts[i].y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
}

/** The part of the polyline between arc lengths a and b, with interpolated end points. */
function slice(pts: readonly Pt[], cum: readonly number[], a: number, b: number): Pt[] {
  const out: Pt[] = [pointAt(pts, cum, a)];
  for (let i = 0; i < pts.length; i++) {
    if (cum[i] > a && cum[i] < b) out.push({ x: pts[i].x, y: pts[i].y });
  }
  out.push(pointAt(pts, cum, b));
  return out;
}

/** The parts of the polyline outside every cut interval, given in arc length on cum. */
export function cutRuns(pts: readonly Pt[], cum: readonly number[], cuts: readonly Interval[]): Pt[][] {
  if (pts.length < 2) return [];
  const total = cum[cum.length - 1];
  const sorted = [...cuts].sort((p, q) => p[0] - q[0]);
  const runs: Pt[][] = [];
  let from = 0;
  const emit = (a: number, b: number): void => {
    if (b - a >= MIN_RUN_M) runs.push(slice(pts, cum, a, b));
  };
  for (const [c0, c1] of sorted) {
    if (c0 > from) emit(from, Math.min(c0, total));
    if (c1 > from) from = c1;
  }
  if (from < total) emit(from, total);
  return runs;
}

/** Arc length of the point on the line closest to p. */
export function projectS(line: RoadLine, p: Pt): number {
  const out = { x: 0, y: 0, t: 0 };
  let best = Infinity;
  let bestS = 0;
  for (let i = 0; i + 1 < line.pts.length; i++) {
    const a = line.pts[i];
    const b = line.pts[i + 1];
    closestOnSegment(p.x, p.y, a.x, a.y, b.x, b.y, out);
    const d = (out.x - p.x) * (out.x - p.x) + (out.y - p.y) * (out.y - p.y);
    if (d < best) {
      best = d;
      bestS = line.cum[i] + out.t * (line.cum[i + 1] - line.cum[i]);
    }
  }
  return bestS;
}

/** Lane arrows at a fixed spacing, one per lane, away from the blocked intervals. */
export function laneArrows(line: RoadLine, blocked: readonly Interval[]): RoadArrow[] {
  const arrows: RoadArrow[] = [];
  if (line.pts.length < 2) return arrows;
  const { arrowEveryM, arrowEndClearM, laneOffsetM } = GROUND.road;
  const total = line.cum[line.cum.length - 1];
  const reach = PAINT.road.arrowLenM;
  for (let s = arrowEveryM / 2; s <= total - arrowEndClearM; s += arrowEveryM) {
    if (s < arrowEndClearM) continue;
    if (blocked.some(([b0, b1]) => s > b0 - reach && s < b1 + reach)) continue;
    const p = pointAt(line.pts, line.cum, s);
    const t = tangentAt(line.pts, line.cum, s);
    const rx = -t.y;
    const ry = t.x;
    arrows.push({ x: p.x + rx * laneOffsetM, y: p.y + ry * laneOffsetM, ux: t.x, uy: t.y });
    arrows.push({ x: p.x - rx * laneOffsetM, y: p.y - ry * laneOffsetM, ux: -t.x, uy: -t.y });
  }
  return arrows;
}

/** Zebra stripes across the road where one of its ends meets a building door. Empty otherwise. */
export function doorZebra(line: RoadLine, door: Pt): Pt[][] {
  if (line.pts.length < 2) return [];
  const first = line.pts[0];
  const last = line.pts[line.pts.length - 1];
  const atStart = Math.hypot(first.x - door.x, first.y - door.y) <= DOOR_NEAR_M;
  const atEnd = Math.hypot(last.x - door.x, last.y - door.y) <= DOOR_NEAR_M;
  if (!atStart && !atEnd) return [];
  const total = line.cum[line.cum.length - 1];
  const back = GROUND.road.zebraBackM;
  const depth = PAINT.road.zebraDepthM;
  const s0 = atStart ? back : total - back - depth;
  const s1 = s0 + depth;
  if (s0 < 0 || s1 > total) return [];
  const a = pointAt(line.pts, line.cum, s0);
  const b = pointAt(line.pts, line.cum, s1);
  const t = tangentAt(line.pts, line.cum, (s0 + s1) / 2);
  const rx = -t.y;
  const ry = t.x;
  const half = GROUND.road.widthM / 2 - PAINT.road.edgeInsetM;
  const stripe = PAINT.road.zebraStripeM;
  const quads: Pt[][] = [];
  for (let d0 = -half; d0 + stripe <= half + 1e-9; d0 += stripe * 2) {
    const d1 = d0 + stripe;
    quads.push([
      { x: a.x + rx * d0, y: a.y + ry * d0 },
      { x: b.x + rx * d0, y: b.y + ry * d0 },
      { x: b.x + rx * d1, y: b.y + ry * d1 },
      { x: a.x + rx * d1, y: a.y + ry * d1 },
    ]);
  }
  return quads;
}

const junctionCache = new WeakMap<AirfieldPayload, JunctionDetail[]>();

function buildJunctions(af: AirfieldPayload): JunctionDetail[] {
  const g = buildRoadGraph(af);
  const roads = af.roads ?? [];
  const half = GROUND.road.widthM / 2;
  const out: JunctionDetail[] = [];
  for (let n = 0; n < g.nodeX.length; n++) {
    if (g.nodeCross[n] >= 0) continue;
    const nx = g.nodeX[n];
    const ny = g.nodeY[n];
    const raw = g.adj[n].map((e) => {
      const o = g.edgeA[e] === n ? g.edgeB[e] : g.edgeA[e];
      const dx = g.nodeX[o] - nx;
      const dy = g.nodeY[o] - ny;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      return { e, ux, uy, ang: atan2Det(uy, ux), road: g.edgeRoad[e] };
    });
    if (raw.length < 2) continue;
    if (raw.length === 2) {
      const [p, q] = raw;
      if (p.road === q.road) continue;
      if (p.ux * q.ux + p.uy * q.uy <= -cosLut(MIN_TURN_RAD)) continue;
    }
    raw.sort((p, q) => p.ang - q.ang || p.e - q.e);
    const legs = raw.map((r) => {
      const pts = r.road >= 0 ? roads[r.road].points : [];
      const ends = pts.length > 0 && [pts[0], pts[pts.length - 1]].some((p) => Math.hypot(p.x - nx, p.y - ny) <= END_NEAR_M);
      return { ux: r.ux, uy: r.uy, road: r.road, ends, giveWay: false };
    });
    const count = legs.length;
    const posLen: number[] = new Array<number>(count).fill(0);
    const negLen: number[] = new Array<number>(count).fill(0);
    const fill: Pt[] = [];
    const kerbLines: Pt[][] = [];
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % count;
      const a = raw[i].ang;
      const b = raw[j].ang;
      const th = wrapAngle(b - a);
      if (th < STRAIGHT_SECTOR_RAD || th >= PI - STRAIGHT_SECTOR_RAD) {
        fill.push({ x: nx, y: ny });
        continue;
      }
      const f = fillet(nx, ny, a, b, half, GROUND.road.kerbRadiusM);
      if (!f) {
        fill.push({ x: nx, y: ny });
        continue;
      }
      fill.push(...arcPoints(f.cx, f.cy, f.r, f.a0, f.sweep, ARC_STEP_M));
      kerbLines.push(arcPoints(f.cx, f.cy, f.r + PAINT.road.edgeInsetM, f.a0, f.sweep, ARC_STEP_M));
      const ta = { x: f.px + cosLut(a) * f.td, y: f.py + sinLut(a) * f.td };
      const tb = { x: f.px + cosLut(b) * f.td, y: f.py + sinLut(b) * f.td };
      posLen[i] = Math.max(posLen[i], (ta.x - nx) * legs[i].ux + (ta.y - ny) * legs[i].uy);
      negLen[j] = Math.max(negLen[j], (tb.x - nx) * legs[j].ux + (tb.y - ny) * legs[j].uy);
    }
    if (legs.some((l) => !l.ends)) {
      for (const l of legs) l.giveWay = l.ends;
    } else {
      for (let i = 2; i < count; i++) legs[i].giveWay = true;
    }
    out.push({ x: nx, y: ny, legs, fill, kerbLines, posLen, negLen });
  }
  return out;
}

function junctionDetails(af: AirfieldPayload): JunctionDetail[] {
  let list = junctionCache.get(af);
  if (!list) {
    list = buildJunctions(af);
    junctionCache.set(af, list);
  }
  return list;
}

/** Road junctions: the nodes where roads fork, cross or turn, with kerb arcs, fill polygon and give way flags. */
export function roadJunctions(af: AirfieldPayload): RoadJunction[] {
  return junctionDetails(af);
}

/** Arc length intervals on a road where its side lines and center line are cut away by junctions. */
function junctionCuts(af: AirfieldPayload, roadIndex: number, line: RoadLine): { left: Interval[]; right: Interval[]; center: Interval[]; block: Interval[] } {
  const cuts = { left: [] as Interval[], right: [] as Interval[], center: [] as Interval[], block: [] as Interval[] };
  const halfWidth = GROUND.road.widthM / 2;
  for (const jn of junctionDetails(af)) {
    const roadsHere = jn.legs.filter((l) => l.road >= 0).map((l) => l.road);
    const lowest = Math.min(...roadsHere);
    const crossing = new Set(roadsHere).size >= 2;
    const node = { x: jn.x, y: jn.y };
    jn.legs.forEach((leg, i) => {
      if (leg.road !== roadIndex) return;
      const s = projectS(line, node);
      const t = tangentAt(line.pts, line.cum, s);
      const forward = leg.ux * t.x + leg.uy * t.y > 0;
      cuts.block.push([s - halfWidth, s + halfWidth]);
      const interval = (len: number): Interval => (forward ? [s, s + len] : [s - len, s]);
      const sides: [number, number, number][] = [
        [jn.posLen[i], -leg.uy, leg.ux],
        [jn.negLen[i], leg.uy, -leg.ux],
      ];
      for (const [len, sx, sy] of sides) {
        if (len <= 0) continue;
        const right = sx * -t.y + sy * t.x > 0;
        (right ? cuts.right : cuts.left).push(interval(len));
      }
      if (leg.ends || (crossing && roadIndex !== lowest)) {
        const center = interval(Math.max(jn.posLen[i], jn.negLen[i], halfWidth));
        cuts.center.push(center);
        cuts.block.push(center);
      }
    });
  }
  return cuts;
}

function giveWayMarks(af: AirfieldPayload): { bar: [Pt, Pt]; tri: Pt[] }[] {
  const marks: { bar: [Pt, Pt]; tri: Pt[] }[] = [];
  const halfWidth = GROUND.road.widthM / 2;
  const { giveWayTriBackM, giveWayTriLenM, giveWayTriWidthM } = PAINT.road;
  for (const jn of junctionDetails(af)) {
    jn.legs.forEach((leg, i) => {
      if (!leg.giveWay) return;
      const m = Math.max(jn.posLen[i], jn.negLen[i], halfWidth + 1);
      const rx = leg.uy;
      const ry = -leg.ux;
      const bx = jn.x + leg.ux * m;
      const by = jn.y + leg.uy * m;
      const outer = halfWidth - PAINT.road.edgeInsetM;
      const cx = jn.x + leg.ux * (m + giveWayTriBackM) + rx * GROUND.road.laneOffsetM;
      const cy = jn.y + leg.uy * (m + giveWayTriBackM) + ry * GROUND.road.laneOffsetM;
      const hl = giveWayTriLenM / 2;
      const hw = giveWayTriWidthM / 2;
      marks.push({
        bar: [
          { x: bx + rx * GIVE_WAY_BAR_INNER_M, y: by + ry * GIVE_WAY_BAR_INNER_M },
          { x: bx + rx * outer, y: by + ry * outer },
        ],
        tri: [
          { x: cx - leg.ux * hl, y: cy - leg.uy * hl },
          { x: cx + leg.ux * hl + rx * hw, y: cy + leg.uy * hl + ry * hw },
          { x: cx + leg.ux * hl - rx * hw, y: cy + leg.uy * hl - ry * hw },
        ],
      });
    });
  }
  return marks;
}

/** All road paint geometry of the airfield, roads in stored order. Allocates every call: call once per payload and cache the result. */
export function roadPaintGeom(af: AirfieldPayload): RoadPaintGeom {
  const geom: RoadPaintGeom = { surfaces: [], edgeLines: [], centerLines: [], arrows: [], zebras: [], fills: [], kerbLines: [], giveWays: [] };
  const roads = af.roads ?? [];
  const half = GROUND.road.widthM / 2 - PAINT.road.edgeInsetM;
  const lines: RoadLine[] = [];
  roads.forEach((road, i) => {
    const line = roundedRoad(road.points);
    lines.push(line);
    const cuts = junctionCuts(af, i, line);
    geom.surfaces.push(line.pts);
    geom.edgeLines.push(...cutRuns(offsetRoad(line, half), line.cum, cuts.right));
    geom.edgeLines.push(...cutRuns(offsetRoad(line, -half), line.cum, cuts.left));
    geom.centerLines.push(...cutRuns(line.pts, line.cum, cuts.center));
    geom.arrows.push(...laneArrows(line, cuts.block));
  });
  for (const b of af.buildings ?? []) {
    const door = buildingDoor(b);
    for (const line of lines) geom.zebras.push(...doorZebra(line, door));
  }
  for (const jn of junctionDetails(af)) {
    geom.fills.push(jn.fill);
    geom.kerbLines.push(...jn.kerbLines);
  }
  geom.giveWays.push(...giveWayMarks(af));
  return geom;
}
