import { BUSINESS } from '@data/index';
import { FIXTURE_FOOTPRINT, FIXTURE_KEYS, TERMINAL_CELL_M, type TerminalGrid } from '@shared/business';
import { fixtureWalkRects } from '@shared/fixtureKit';
import { DOOR_WALL, OPENING_WALL, openingClearM, openingSpan } from '@shared/openings';
import { PROP_STEP_M, blocks, propRect } from '@shared/props';
import { fixtureCells } from '@shared/terminalOps';
import { AUD, stepAud, zoneAccess, type ZoneAccess } from '@shared/terminalZones';

/** Sub cells per terminal cell side. */
export const NAV_SUB = TERMINAL_CELL_M / PROP_STEP_M;
/** Kind of a sub cell: open floor, hard (no floor or fixture body), prop (blocking prop, entered only as a goal). */
export const NAV = { Open: 0, Hard: 1, Prop: 2 } as const;

const SEATING_ID = FIXTURE_KEYS.indexOf('seating') + 1;
/** fixtureRot at or above this marks the tail of a two cell fixture. */
const TAIL_ROT = 5;
/** Half the width of a queue lane in meters. */
const LANE_HALF_M = BUSINESS.queueLine.laneWidthM / 2;

/** The 0.5 m navigation grid of one terminal grid (PX9). Never saved, rebuilt when the walking graph changes. */
export interface NavGrid {
  /** Width in sub cells, g.w times NAV_SUB. */
  w: number;
  /** Height in sub cells, g.h times NAV_SUB. */
  h: number;
  /** Logical sub cell of array sub cell (0, 0). */
  x0: number;
  y0: number;
  /** Kind per sub cell, see NAV. */
  kind: Uint8Array;
  /** Array cell of the fixture anchor whose walk mask or seating body holds the sub cell, minus (prop index + 2) for a blocking prop, else -1. */
  owner: Int32Array;
  /** Index into g.queueLines of the line whose lane holds the sub cell, else -1. */
  lane: Int16Array;
  /** Zone access of the terminal cell edges, built without the 2 m prop blocking. */
  access: ZoneAccess;
  /**
   * Door frames per sub cell: bit d (0 -x, 1 +x, 2 -y, 3 +y) is set when the step in direction d crosses a door edge
   * outside the door's clear width, so walkers pass a narrow door through its opening and never through its wall stubs.
   */
  cut: Uint8Array;
  /**
   * Goal independent steps per sub cell: bit d (0 -x, 1 +x, 2 -y, 3 +y) is set when the neighbour exists, the zone access
   * lets a passenger across the terminal cell edge, and the neighbour is open floor outside every queue lane. Such a step
   * is allowed for any goal, so the flow fill and the walk read one byte instead of the full rule.
   */
  pass: Uint8Array;
}

/** Column and row step of the four edge directions, in the order stepAud takes them: -x, +x, -y, +y. */
const NAV_DX = Int8Array.of(-1, 1, 0, 0);
const NAV_DY = Int8Array.of(0, 0, -1, 1);

/** Squared distance from (x, y) to the segment from (ax, ay) to (bx, by). */
function segDist2(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const l2 = vx * vx + vy * vy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / l2)) : 0;
  const px = ax + vx * t - x;
  const py = ay + vy * t - y;
  return px * px + py * py;
}

/** Longest side of any fixture footprint, in cells: how far a fixture's cells reach from its anchor. */
const FIXTURE_REACH = Math.max(...Object.values(FIXTURE_FOOTPRINT).flat(2));

/** Builds the navigation grid of a terminal grid. Deterministic: fixtures, props and lines in list order. */
export function buildNavGrid(g: TerminalGrid, access: ZoneAccess = zoneAccess(g, false)): NavGrid {
  const w = g.w * NAV_SUB;
  const h = g.h * NAV_SUB;
  const n: NavGrid = {
    w,
    h,
    x0: g.x0 * NAV_SUB,
    y0: g.y0 * NAV_SUB,
    kind: new Uint8Array(w * h),
    owner: new Int32Array(w * h).fill(-1),
    lane: new Int16Array(w * h).fill(-1),
    access,
    pass: new Uint8Array(w * h),
    cut: new Uint8Array(w * h),
  };
  stampNav(n, g, 0, 0, g.w - 1, g.h - 1);
  return n;
}

/**
 * Brings n up to date after an edit of the grid's array cells from (cx0, cy0) to (cx1, cy1), inclusive, and any zone
 * access change: the sub cells of those cells are stamped again and the access table is taken, the table zoneAccess
 * builds without prop blocking. The result equals a fresh build. The grid must not have grown since n was built.
 */
export function updateNavGrid(n: NavGrid, g: TerminalGrid, cx0: number, cy0: number, cx1: number, cy1: number, access: ZoneAccess = zoneAccess(g, false)): void {
  n.access = access;
  stampNav(n, g, Math.max(0, cx0), Math.max(0, cy0), Math.min(g.w - 1, cx1), Math.min(g.h - 1, cy1));
}

/** Stamps the sub cells of array cells (cx0, cy0) to (cx1, cy1), inclusive, from the grid, then their steps. */
function stampNav(n: NavGrid, g: TerminalGrid, cx0: number, cy0: number, cx1: number, cy1: number): void {
  const { w, h } = n;
  // The region in array sub cells, end exclusive.
  const rx0 = cx0 * NAV_SUB;
  const ry0 = cy0 * NAV_SUB;
  const rx1 = (cx1 + 1) * NAV_SUB;
  const ry1 = (cy1 + 1) * NAV_SUB;
  for (let sy = ry0; sy < ry1; sy++) {
    n.kind.fill(NAV.Open, sy * w + rx0, sy * w + rx1);
    n.owner.fill(-1, sy * w + rx0, sy * w + rx1);
    n.lane.fill(-1, sy * w + rx0, sy * w + rx1);
    n.cut.fill(0, sy * w + rx0, sy * w + rx1);
  }

  // (a) No floor is hard.
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      if (g.floor[cy * g.w + cx]! > 0) continue;
      for (let j = 0; j < NAV_SUB; j++) n.kind.fill(NAV.Hard, (cy * NAV_SUB + j) * w + cx * NAV_SUB, (cy * NAV_SUB + j) * w + (cx + 1) * NAV_SUB);
    }
  }

  // (b) Blocking props.
  for (let pi = 0; pi < g.props.length; pi++) {
    const p = g.props[pi]!;
    if (!blocks(p)) continue;
    const r = propRect(p);
    if (!r) continue;
    for (let sy = Math.max(r.sy0 - n.y0, ry0); sy < Math.min(r.sy1 - n.y0, ry1); sy++) {
      for (let sx = Math.max(r.sx0 - n.x0, rx0); sx < Math.min(r.sx1 - n.x0, rx1); sx++) {
        const s = sy * w + sx;
        if (n.kind[s] !== NAV.Open) continue;
        n.kind[s] = NAV.Prop;
        n.owner[s] = -(pi + 2);
      }
    }
  }

  // (c) Fixture bodies are hard, seats are goals, walk masks reopen their lanes. Fixtures win over props.
  for (let ay = Math.max(0, cy0 - FIXTURE_REACH); ay <= Math.min(g.h - 1, cy1 + FIXTURE_REACH); ay++) {
    for (let ax = Math.max(0, cx0 - FIXTURE_REACH); ax <= Math.min(g.w - 1, cx1 + FIXTURE_REACH); ax++) {
      const a = ay * g.w + ax;
      if (g.fixture[a] === 0 || g.fixtureRot[a]! >= TAIL_ROT) continue;
      const body = g.fixture[a] === SEATING_ID ? NAV.Prop : NAV.Hard;
      let rects: ReturnType<typeof fixtureWalkRects> | null = null;
      for (const c of fixtureCells(g, a)) {
        const cx = c % g.w;
        const cy = (c - cx) / g.w;
        if (cx < cx0 || cy < cy0 || cx > cx1 || cy > cy1) continue;
        rects ??= fixtureWalkRects(g, a);
        for (let j = 0; j < NAV_SUB; j++) {
          for (let i = 0; i < NAV_SUB; i++) {
            const sx = cx * NAV_SUB + i;
            const sy = cy * NAV_SUB + j;
            const s = sy * w + sx;
            n.kind[s] = body;
            n.owner[s] = body === NAV.Prop ? a : -1;
            const mx = (sx + n.x0 + 0.5) * PROP_STEP_M;
            const my = (sy + n.y0 + 0.5) * PROP_STEP_M;
            for (const r of rects) {
              if (mx > r.x0 && mx < r.x1 && my > r.y0 && my < r.y1) {
                n.kind[s] = NAV.Open;
                n.owner[s] = a;
                break;
              }
            }
          }
        }
      }
    }
  }

  // (d) Queue lanes over plain open sub cells.
  for (let i = 0; i < g.queueLines.length; i++) {
    const pts = g.queueLines[i]!.pts;
    for (let k = 2; k + 1 < pts.length; k += 2) {
      const ax = pts[k - 2]!;
      const ay = pts[k - 1]!;
      const bx = pts[k]!;
      const by = pts[k + 1]!;
      const sx0 = Math.max(Math.floor((Math.min(ax, bx) - LANE_HALF_M) / PROP_STEP_M) - n.x0, rx0);
      const sx1 = Math.min(Math.ceil((Math.max(ax, bx) + LANE_HALF_M) / PROP_STEP_M) - n.x0, rx1 - 1);
      const sy0 = Math.max(Math.floor((Math.min(ay, by) - LANE_HALF_M) / PROP_STEP_M) - n.y0, ry0);
      const sy1 = Math.min(Math.ceil((Math.max(ay, by) + LANE_HALF_M) / PROP_STEP_M) - n.y0, ry1 - 1);
      for (let sy = sy0; sy <= sy1; sy++) {
        for (let sx = sx0; sx <= sx1; sx++) {
          const s = sy * w + sx;
          if (n.kind[s] !== NAV.Open || n.owner[s] !== -1) continue;
          const mx = (sx + n.x0 + 0.5) * PROP_STEP_M;
          const my = (sy + n.y0 + 0.5) * PROP_STEP_M;
          if (segDist2(mx, my, ax, ay, bx, by) < LANE_HALF_M * LANE_HALF_M) n.lane[s] = i;
        }
      }
    }
  }

  // (e) Door frames: only the sub cells whose centre lies within half the clear width of the opening's middle pass.
  for (const o of g.openings) {
    if (DOOR_WALL[OPENING_WALL[o.kind]!] !== 1) continue;
    const half = openingClearM(o.kind) / 2;
    const subs = openingSpan(o.kind) * NAV_SUB;
    const along0 = (o.h === 1 ? o.x : o.y) * NAV_SUB;
    const mid = (along0 + subs / 2) * PROP_STEP_M;
    // The first sub cell row (or column) on the +side of the edge, and the step direction from the -side across it.
    const edge = (o.h === 1 ? o.y : o.x) * NAV_SUB;
    const dPlus = o.h === 1 ? 3 : 1;
    for (let k = 0; k < subs; k++) {
      if (Math.abs((along0 + k + 0.5) * PROP_STEP_M - mid) <= half) continue;
      const a = along0 + k;
      // Array sub cells on the -side (ax, ay) and the +side (bx, by) of the edge.
      const ax = (o.h === 1 ? a : edge - 1) - n.x0;
      const ay = (o.h === 1 ? edge - 1 : a) - n.y0;
      const bx = (o.h === 1 ? a : edge) - n.x0;
      const by = (o.h === 1 ? edge : a) - n.y0;
      if (ax >= rx0 && ay >= ry0 && ax < rx1 && ay < ry1) n.cut[ay * w + ax] = n.cut[ay * w + ax]! | (1 << dPlus);
      if (bx >= rx0 && by >= ry0 && bx < rx1 && by < ry1) n.cut[by * w + bx] = n.cut[by * w + bx]! | (1 << (dPlus ^ 1));
    }
  }
  // The steps of the region and of the sub cells beside it, which step into it.
  rebuildNavPass(n, g, Math.max(0, rx0 - 1), Math.max(0, ry0 - 1), Math.min(w, rx1 + 1), Math.min(h, ry1 + 1));
}

/**
 * Recomputes the pass table of n from its kind, lane, cut and access arrays, for array sub cells x0 to x1 - 1 and y0
 * to y1 - 1, the whole grid by default. Run after any edit of those arrays.
 */
export function rebuildNavPass(n: NavGrid, g: TerminalGrid, x0 = 0, y0 = 0, x1 = n.w, y1 = n.h): void {
  const { w, h } = n;
  for (let sy = y0; sy < y1; sy++) {
    for (let sx = x0; sx < x1; sx++) {
      const cx = Math.floor(sx / NAV_SUB);
      const cy = Math.floor(sy / NAV_SUB);
      let bits = 0;
      for (let d = 0; d < 4; d++) {
        const nx = sx + NAV_DX[d]!;
        const ny = sy + NAV_DY[d]!;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const m = ny * w + nx;
        if (n.kind[m] !== NAV.Open || n.lane[m]! >= 0 || ((n.cut[sy * w + sx]! >> d) & 1) !== 0) continue;
        const across = Math.floor(nx / NAV_SUB) !== cx || Math.floor(ny / NAV_SUB) !== cy;
        if (across && (stepAud(n.access, g, cx, cy, d) & AUD.Pax) === 0) continue;
        bits |= 1 << d;
      }
      n.pass[sy * w + sx] = bits;
    }
  }
}

/** Array sub cell index of the point (x, y) in logical grid meters, -1 outside the grid. */
export function navIndex(n: NavGrid, x: number, y: number): number {
  const sx = Math.floor(x / PROP_STEP_M) - n.x0;
  const sy = Math.floor(y / PROP_STEP_M) - n.y0;
  return sx < 0 || sy < 0 || sx >= n.w || sy >= n.h ? -1 : sy * n.w + sx;
}

/** True when sub cell s is plain: open floor outside every walk mask, prop body and queue lane. */
export function navPlain(n: NavGrid, s: number): boolean {
  return n.kind[s] === NAV.Open && n.owner[s] === -1 && n.lane[s]! < 0;
}

/** True when a passenger may be given a spot at the point (x, y) in logical grid meters: it lies on a plain sub cell. */
export function navStandAt(n: NavGrid, x: number, y: number): boolean {
  const s = navIndex(n, x, y);
  return s >= 0 && navPlain(n, s);
}

/** Array cell of the terminal cell that holds sub cell s. */
export function navCellOf(n: NavGrid, s: number): number {
  const sx = s % n.w;
  const sy = (s - sx) / n.w;
  return Math.floor(sy / NAV_SUB) * (n.w / NAV_SUB) + Math.floor(sx / NAV_SUB);
}
