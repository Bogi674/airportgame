import { BUSINESS } from '@data/index';
import { FIXTURE_KEYS, TERMINAL_CELL_M, type QueueLine, type TerminalGrid } from './business';
import { SOLID_WALL } from './openings';
import { cellIndex, fixtureCells, hEdgeIndex, vEdgeIndex } from './terminalOps';
import { frontStep } from './useArea';
import type { Problem } from './validate';

/**
 * Drawn queue lines (PX5, owner 2026-12-01). A line starts on the centre of the front cell of a queue fixture and
 * runs back along the corners the player laid on the 0.5 m grid. It feeds the bank of desks beside its head: the head
 * desk plus every desk of the same kind, mode and facing whose front cells continue the row of front cells. Shared by
 * the sim, which builds the queue spots, and the tool, which shows the same checks as a ghost.
 */
const Q = BUSINESS.queueLine;
/** Fixtures whose queue a line may carry: every service fixture except the washroom. */
const QUEUE_KEYS = ['checkIn', 'kiosk', 'bagDrop', 'security', 'passport', 'gateDesk', 'eGate', 'customs', 'securityExit'] as const;
const QUEUE_IDS: readonly number[] = QUEUE_KEYS.map((k) => FIXTURE_KEYS.indexOf(k) + 1);
/** fixtureRot below this marks the anchor of a fixture. */
const TAIL_ROT = 5;
/** Grid step of line corners in meters. */
export const LINE_STEP_M = 0.5;
const EPS = 1e-6;

/** The cell in front of one footprint cell of a queue fixture, where its queue starts. */
export interface QueueFront {
  /** Array cell of the fixture anchor. */
  anchor: number;
  /** Logical front cell. */
  x: number;
  y: number;
  /** Cell step from the fixture toward the front, the way the queue leaves it. */
  dx: number;
  dy: number;
}

/** Every front cell of every queue fixture on a floor, in anchor order. A front cell outside the grid is left out. */
export function queueFronts(g: TerminalGrid): QueueFront[] {
  const out: QueueFront[] = [];
  for (let c = 0; c < g.fixture.length; c++) {
    if (!QUEUE_IDS.includes(g.fixture[c]!) || g.fixtureRot[c]! >= TAIL_ROT) continue;
    const code = g.fixtureRot[c]!;
    const [dx, dy] = frontStep(code === 0 ? 0 : code - 1);
    const cells = fixtureCells(g, c);
    for (const f of cells) {
      const x = g.x0 + (f % g.w);
      const y = g.y0 + Math.floor(f / g.w);
      const j = cellIndex(g, x + dx, y + dy);
      if (j < 0 || cells.includes(j)) continue;
      out.push({ anchor: c, x: x + dx, y: y + dy, dx, dy });
    }
  }
  return out;
}

/** Index in fronts of the front cell whose centre lies within `snapM` of (x, y) in grid meters, nearest first. -1 when none. */
export function frontNear(fronts: readonly QueueFront[], x: number, y: number, snapM: number = EPS): number {
  let best = -1;
  let bestD = snapM;
  for (let i = 0; i < fronts.length; i++) {
    const f = fronts[i]!;
    const d = Math.hypot((f.x + 0.5) * TERMINAL_CELL_M - x, (f.y + 0.5) * TERMINAL_CELL_M - y);
    if (d < bestD || (best < 0 && d <= bestD)) {
      best = i;
      bestD = d;
    }
  }
  return best;
}

/**
 * Anchors of the bank of the front at index i, in ascending order: the fixtures of the same kind and mode facing the
 * same way whose front cells join the row of i's front cell step by step across the facing.
 */
export function queueBank(g: TerminalGrid, fronts: readonly QueueFront[], i: number): number[] {
  const f0 = fronts[i]!;
  const kind = g.fixture[f0.anchor]!;
  const mode = g.fixtureMode[f0.anchor]!;
  const same = (f: QueueFront): boolean => f.dx === f0.dx && f.dy === f0.dy && g.fixture[f.anchor] === kind && g.fixtureMode[f.anchor] === mode;
  const inBank = new Set<number>([i]);
  const todo = [i];
  while (todo.length > 0) {
    const a = fronts[todo.pop()!]!;
    for (let k = 0; k < fronts.length; k++) {
      if (inBank.has(k)) continue;
      const b = fronts[k]!;
      // A neighbour across the facing: one cell along the row, same depth.
      if (!same(b) || Math.abs(b.x - a.x) + Math.abs(b.y - a.y) !== 1 || (b.x - a.x) * a.dx + (b.y - a.y) * a.dy !== 0) continue;
      inBank.add(k);
      todo.push(k);
    }
  }
  return [...new Set([...inBank].map((k) => fronts[k]!.anchor))].sort((p, q) => p - q);
}

/** Length of a line in meters. */
export function lineLength(pts: readonly number[]): number {
  let len = 0;
  for (let i = 2; i + 1 < pts.length; i += 2) len += Math.hypot(pts[i]! - pts[i - 2]!, pts[i + 1]! - pts[i - 1]!);
  return len;
}

/**
 * The point at arc s meters from the head of a line (clamped to the line), written to out as x, y, then the unit
 * direction toward the head, in grid meters. At the head the direction is that of the first segment, reversed.
 */
export function linePoint(pts: readonly number[], s: number, out: Float64Array): void {
  let rest = Math.max(0, s);
  let i = 2;
  for (; i + 1 < pts.length; i += 2) {
    const seg = Math.hypot(pts[i]! - pts[i - 2]!, pts[i + 1]! - pts[i - 1]!);
    if (rest <= seg || i + 3 >= pts.length) {
      const f = seg > 0 ? Math.min(rest, seg) / seg : 0;
      out[0] = pts[i - 2]! + (pts[i]! - pts[i - 2]!) * f;
      out[1] = pts[i - 1]! + (pts[i + 1]! - pts[i - 1]!) * f;
      out[2] = seg > 0 ? (pts[i - 2]! - pts[i]!) / seg : 0;
      out[3] = seg > 0 ? (pts[i - 1]! - pts[i + 1]!) / seg : 0;
      return;
    }
    rest -= seg;
  }
  out[0] = pts[0] ?? 0;
  out[1] = pts[1] ?? 0;
  out[2] = 0;
  out[3] = 0;
}

/** How far back from the end of a line its mouth sits: the middle of the last 0.5 m sub cell. */
export const MOUTH_BACK_M = LINE_STEP_M / 2;

/** Where a queue joins its line: the last point of the line moved `back` meters (at most one segment) toward the head. Written to out as x, y. */
export function lineMouth(pts: readonly number[], back: number, out: Float64Array): void {
  const m = pts.length;
  const ex = pts[m - 2]!;
  const ey = pts[m - 1]!;
  const vx = pts[m - 4]! - ex;
  const vy = pts[m - 3]! - ey;
  const seg = Math.hypot(vx, vy);
  const f = seg > 0 ? Math.min(back, seg) / seg : 0;
  out[0] = ex + vx * f;
  out[1] = ey + vy * f;
}

/** Arc length in meters from the head to the point of a line nearest (x, y). The first segment wins a tie. */
export function lineProject(pts: readonly number[], x: number, y: number): number {
  let best = Infinity;
  let arc = 0;
  let before = 0;
  for (let i = 2; i + 1 < pts.length; i += 2) {
    const ax = pts[i - 2]!;
    const ay = pts[i - 1]!;
    const vx = pts[i]! - ax;
    const vy = pts[i + 1]! - ay;
    const seg = Math.hypot(vx, vy);
    const t = seg > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (seg * seg))) : 0;
    const px = ax + vx * t - x;
    const py = ay + vy * t - y;
    const d2 = px * px + py * py;
    if (d2 < best - EPS) {
      best = d2;
      arc = before + seg * t;
    }
    before += seg;
  }
  return arc;
}

/** Price of a line from its length. */
export function lineCost(pts: readonly number[]): number {
  return Math.round(lineLength(pts) * Q.pricePerM);
}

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

/** Index of the topmost line whose lane covers (x, y) in grid meters, -1 when none. */
export function lineAt(lines: readonly QueueLine[], x: number, y: number): number {
  const r = Q.laneWidthM / 2;
  for (let i = lines.length - 1; i >= 0; i--) {
    const p = lines[i]!.pts;
    for (let k = 2; k + 1 < p.length; k += 2) if (segDist2(x, y, p[k - 2]!, p[k - 1]!, p[k]!, p[k + 1]!) <= r * r + EPS) return i;
  }
  return -1;
}

/** A solid wall (wall or glass) on the edge between two 4 adjacent logical cells. */
function wallBetween(g: TerminalGrid, x0: number, y0: number, x1: number, y1: number): boolean {
  const solid = (w: number | undefined): boolean => w !== undefined && SOLID_WALL[w] === 1;
  if (y0 === y1) {
    const e = vEdgeIndex(g, Math.max(x0, x1), y0);
    return e >= 0 && solid(g.vWall[e]);
  }
  const e = hEdgeIndex(g, x0, Math.max(y0, y1));
  return e >= 0 && solid(g.hWall[e]);
}

/** Result of checking a line: the problem, or null with the price and the front index of its head. */
export interface LinePlan {
  problem: Problem | null;
  cost: number;
  front: number;
}

/**
 * Checks a line before it is placed (PX5). The points must lie on the 0.5 m grid with no zero length segment, the head
 * on the centre of a free queue fixture front, and the whole line over floor without fixtures or solid walls. A bank
 * already fed by another line refuses a second one. `skip` leaves out one existing line, for a move.
 */
export function planQueueLine(g: TerminalGrid, pts: readonly number[], skip = -1): LinePlan {
  const fail = (code: string, args?: Record<string, number | string>): LinePlan => ({ problem: { code, args }, cost: 0, front: -1 });
  if (pts.length < 4 || pts.length % 2 !== 0 || pts.length > Q.maxPoints * 2) return fail('queueLineShape');
  for (const v of pts) if (!Number.isFinite(v) || Math.abs(v / LINE_STEP_M - Math.round(v / LINE_STEP_M)) > EPS) return fail('queueLineShape');
  for (let i = 2; i + 1 < pts.length; i += 2) if (pts[i] === pts[i - 2] && pts[i + 1] === pts[i - 1]) return fail('queueLineShape');
  const fronts = queueFronts(g);
  const front = frontNear(fronts, pts[0]!, pts[1]!);
  if (front < 0) return fail('queueLineHead');
  const bank = queueBank(g, fronts, front);
  for (let i = 0; i < g.queueLines.length; i++) {
    if (i === skip) continue;
    const p = g.queueLines[i]!.pts;
    const k = frontNear(fronts, p[0]!, p[1]!);
    if (k >= 0 && bank.includes(fronts[k]!.anchor)) return fail('queueLineBankTaken');
  }
  // Walk each segment in quarter steps and check every cell it enters and every edge it crosses.
  let px = Math.floor(pts[0]! / TERMINAL_CELL_M);
  let py = Math.floor(pts[1]! / TERMINAL_CELL_M);
  for (let i = 2; i + 1 < pts.length; i += 2) {
    const ax = pts[i - 2]!;
    const ay = pts[i - 1]!;
    const len = Math.hypot(pts[i]! - ax, pts[i + 1]! - ay);
    const n = Math.ceil(len / (LINE_STEP_M / 2));
    for (let s = 0; s <= n; s++) {
      const x = ax + ((pts[i]! - ax) * s) / n;
      const y = ay + ((pts[i + 1]! - ay) * s) / n;
      // A point on a cell border belongs to the cell on its near side, so a line along a wall stays on its floor.
      const cx = Math.floor((x - Math.sign(pts[i]! - ax) * EPS) / TERMINAL_CELL_M);
      const cy = Math.floor((y - Math.sign(pts[i + 1]! - ay) * EPS) / TERMINAL_CELL_M);
      const c = cellIndex(g, cx, cy);
      if (c < 0 || g.floor[c] === 0) return fail('queueLineFloor');
      if (g.fixture[c] !== 0) return fail('queueLineBlocked');
      if (cx !== px || cy !== py) {
        // A diagonal step crosses two edges: it is blocked when both routes through a corner cell meet a wall.
        if (cx !== px && cy !== py) {
          const viaX = wallBetween(g, px, py, cx, py) || wallBetween(g, cx, py, cx, cy);
          const viaY = wallBetween(g, px, py, px, cy) || wallBetween(g, px, cy, cx, cy);
          if (viaX && viaY) return fail('queueLineWall');
        } else if (wallBetween(g, px, py, cx, cy)) return fail('queueLineWall');
        px = cx;
        py = cy;
      }
    }
  }
  return { problem: null, cost: lineCost(pts), front };
}

/**
 * Writes spots along a line from its head every `step` meters into out as x, y pairs in grid meters, up to `max`
 * spots. Returns how many were written.
 */
export function lineSpots(pts: readonly number[], step: number, max: number, out: Float64Array): number {
  let n = 0;
  let at = 0;
  for (let i = 2; i + 1 < pts.length && n < max; i += 2) {
    const ax = pts[i - 2]!;
    const ay = pts[i - 1]!;
    const bx = pts[i]!;
    const by = pts[i + 1]!;
    const seg = Math.hypot(bx - ax, by - ay);
    // A spot on a corner belongs to the next segment, except at the far end of the line.
    while ((at < seg - EPS || (i + 2 >= pts.length && at <= seg + EPS)) && n < max) {
      const f = seg > 0 ? at / seg : 0;
      out[n * 2] = ax + (bx - ax) * f;
      out[n * 2 + 1] = ay + (by - ay) * f;
      n++;
      at += step;
    }
    at -= seg;
  }
  return n;
}

/** The centre of front cell f in grid meters, where a line head sits. */
export function frontCentreM(f: QueueFront): [number, number] {
  return [(f.x + 0.5) * TERMINAL_CELL_M, (f.y + 0.5) * TERMINAL_CELL_M];
}

/**
 * The two belt rails of a line (PX5), each the line offset by `half` meters to one side with mitred corners, as flat
 * x, y lists in grid meters from the head to the far end. Left first, by the way the line runs from its head.
 */
export function beltRails(pts: readonly number[], half: number): [number[], number[]] {
  const left: number[] = [];
  const right: number[] = [];
  const m = pts.length / 2;
  for (let i = 0; i < m; i++) {
    const x = pts[2 * i]!;
    const y = pts[2 * i + 1]!;
    // Unit normals of the segments before and after this corner; an end uses its one segment.
    const a = i > 0 ? unitNormal(pts, i - 1) : unitNormal(pts, i);
    const b = i < m - 1 ? unitNormal(pts, i) : a;
    let nx = a[0] + b[0];
    let ny = a[1] + b[1];
    const nl = Math.hypot(nx, ny);
    if (nl < EPS) {
      nx = a[0];
      ny = a[1];
    } else {
      nx /= nl;
      ny /= nl;
    }
    // Mitre length: half over the cosine of half the turn, capped so a sharp turn does not spike.
    const cos = Math.max(0.35, nx * a[0] + ny * a[1]);
    const d = half / cos;
    left.push(x + nx * d, y + ny * d);
    right.push(x - nx * d, y - ny * d);
  }
  return [left, right];
}

/** Unit normal, a quarter turn left of the direction of segment s of a line. */
function unitNormal(pts: readonly number[], s: number): [number, number] {
  const dx = pts[2 * s + 2]! - pts[2 * s]!;
  const dy = pts[2 * s + 3]! - pts[2 * s + 1]!;
  const l = Math.hypot(dx, dy) || 1;
  return [dy / l, -dx / l];
}
