import { PROFILES } from '@data/index';
import { TERMINAL_CELL_M, type TerminalGrid } from '@shared/business';
import { PROP_STEP_M } from '@shared/props';
import { AUD, stepAud } from '@shared/terminalZones';
import { TICK_SECONDS } from '@shared/time';
import { atan2Det, TWO_PI } from '@shared/trig';
import { HEADING_STEPS } from '@shared/snapshot';
import { NAV, NAV_SUB, buildNavGrid, navCellOf, navIndex, type NavGrid } from '../terminal/navGrid';
import type { WalkGraph } from '../terminal/walkGraph';
import { PAX_MODE, type PassengerStore } from './passengers';

const MOTION = PROFILES.paxMotion;
const CELL = TERMINAL_CELL_M;
/** Column and row step of the four edge directions, in the order stepAud takes them: -x, +x, -y, +y. */
const DX = Int8Array.of(-1, 1, 0, 0);
const DY = Int8Array.of(0, 0, -1, 1);
const STEP = PROP_STEP_M;
/** Half the width of a walker, in metres: the distance it keeps from a sub cell it may not enter. */
const RADIUS = MOTION.bodyRadiusM;
/** Distance of a sub cell a flow field did not reach. */
const UNREACHED = 0xffff;
const SEP2 = MOTION.separationM ** 2;
const SETTLE_DWELL2 = MOTION.settleDwellM ** 2;
const ARRIVE2 = MOTION.arriveM ** 2;
const REST2 = Math.max(MOTION.restM, MOTION.settleDwellM) ** 2;
/** A waypoint closer than this, in metres, counts as reached. */
const WAYPOINT_EPS_M = 1e-4;
/** Two walkers closer than this squared, in metres, stand on one spot. */
const SAME_SPOT2 = 1e-8;
/** How far inside its settle ring a waiting passenger stops when it walks back, in metres. */
const SETTLE_DWELL_IN = MOTION.settleDwellM - MOTION.arriveM;
/** Passenger modes as plain module values, read once per step of every passenger. */
const FREE = PAX_MODE.Free;
const WALKING = PAX_MODE.Walking;
const DWELLING = PAX_MODE.Dwelling;

/** Flow fields of one grid: sub cell steps to a goal, UNREACHED where it cannot be reached. Reused least recently used. */
interface FieldSet {
  key: Int32Array;
  stamp: Int32Array;
  dist: Uint16Array[];
  clock: number;
}

/** Heading byte of the step (ex, ey) in the grid frame. */
export function stepHeading(ex: number, ey: number): number {
  return Math.round((atan2Det(ey, ex) * HEADING_STEPS) / TWO_PI) & (HEADING_STEPS - 1);
}

/**
 * Moves the passengers toward their goals (PX7, PX9). Placement in the cohorts writes a goal per passenger; every tick
 * each shown passenger steps toward its waypoint at its own speed over the 0.5 m navigation grid. It enters a sub cell
 * only where `navEnter` lets it and crosses a terminal cell edge only where the zone access lets a passenger through,
 * and it keeps its body radius from what it may not enter, so nobody walks through a wall, a desk or a closed zone edge.
 * Waypoints are the goal itself when it is in sight, else a sub cell down the cached flow field of the goal, as far as
 * the passenger can see. A spatial hash keeps walkers apart. Every value here is derived, so a restore rebuilds it.
 */
export class PaxMotion {
  private fields: FieldSet[] = [];
  private navs: NavGrid[] = [];
  private version = -1;
  private gridCount = -1;
  private queue = new Int32Array(0);
  /** Spatial hash over the array cells of every grid, grid g starting at base[g]. */
  private base = new Int32Array(0);
  private head = new Int32Array(0);
  private readonly link: Int32Array;

  constructor(cap: number) {
    this.link = new Int32Array(cap);
  }

  /** Rebuilds the navigation grids and drops every flow field when the walk graphs changed, and sizes the hash. */
  sync(version: number, grids: readonly TerminalGrid[]): void {
    if (version === this.version && grids.length === this.gridCount) return;
    this.version = version;
    this.gridCount = grids.length;
    this.navs = grids.map((grid) => buildNavGrid(grid));
    this.fields = this.navs.map((n) => ({
      key: new Int32Array(MOTION.fieldCache).fill(-1),
      stamp: new Int32Array(MOTION.fieldCache),
      dist: Array.from({ length: MOTION.fieldCache }, () => new Uint16Array(n.w * n.h).fill(UNREACHED)),
      clock: 0,
    }));
    this.base = new Int32Array(grids.length + 1);
    let largest = 0;
    for (let g = 0; g < grids.length; g++) {
      const n = grids[g]!.w * grids[g]!.h;
      this.base[g + 1] = this.base[g]! + n;
    }
    for (const n of this.navs) largest = Math.max(largest, n.w * n.h);
    this.head = new Int32Array(this.base[grids.length]!);
    if (this.queue.length < largest) this.queue = new Int32Array(largest);
  }

  /** The navigation grid of grid g, built by the last sync. */
  nav(g: number): NavGrid | undefined {
    return this.navs[g];
  }

  /** One tick of movement for every shown passenger. `tick` picks the passengers whose waypoint is planned again. */
  step(tick: number, s: PassengerStore, grids: readonly TerminalGrid[]): void {
    const head = this.head;
    const link = this.link;
    const base = this.base;
    const modes = s.mode;
    const shown = s.shown;
    const pgrid = s.pgrid;
    const xs = s.x;
    const ys = s.y;
    const gxs = s.gx;
    const gys = s.gy;
    const hi = s.hi;
    head.fill(-1);
    for (let q = 0; q < hi; q++) {
      if (modes[q] === FREE || shown[q] === 0) continue;
      const g = pgrid[q]!;
      const grid = grids[g];
      if (!grid) continue;
      const cell = cellOf(grid, xs[q]!, ys[q]!);
      if (cell < 0) continue;
      const key = base[g]! + cell;
      link[q] = head[key]!;
      head[key] = q;
    }
    const r = tick % MOTION.replanTicks;
    const turn = tick % MOTION.settledEvery;
    const sepTurn = tick % MOTION.sepEvery;
    for (let q = 0; q < hi; q++) {
      const mode = modes[q]!;
      if (mode === FREE || shown[q] === 0) continue;
      if ((q + turn) % MOTION.settledEvery !== 0) {
        // A passenger on its spot, or a waiting one within restM of its spot, shuffles only every settledEvery ticks.
        const dx = gxs[q]! - xs[q]!;
        const dy = gys[q]! - ys[q]!;
        if (dx * dx + dy * dy <= (mode === DWELLING ? REST2 : ARRIVE2)) continue;
      }
      const g = pgrid[q]!;
      const grid = grids[g];
      const n = this.navs[g];
      if (!grid || !n) continue;
      if (q % MOTION.replanTicks === r) this.plan(s, q, g, grid, n);
      this.move(s, q, g, grid, n, (q + sepTurn) % MOTION.sepEvery === 0);
    }
  }

  /** Keeps passenger q where it is: its goal cannot be reached on foot, so it waits for the next goal. */
  private stand(s: PassengerStore, q: number): void {
    s.wx[q] = s.x[q]!;
    s.wy[q] = s.y[q]!;
  }

  /** Puts passenger q on its goal at once. Used when the goal cannot be reached on foot. */
  private snap(s: PassengerStore, q: number): void {
    s.x[q] = s.gx[q]!;
    s.y[q] = s.gy[q]!;
    s.wx[q] = s.gx[q]!;
    s.wy[q] = s.gy[q]!;
    s.heading[q] = s.gHead[q]!;
  }

  /** Picks the waypoint of passenger q: its goal when in sight, else the farthest sub cell in sight down the goal's flow field. */
  private plan(s: PassengerStore, q: number, g: number, grid: TerminalGrid, n: NavGrid): void {
    const a = navIndex(n, s.x[q]!, s.y[q]!);
    const goal = navIndex(n, s.gx[q]!, s.gy[q]!);
    if (a < 0) {
      this.snap(s, q);
      return;
    }
    if (goal < 0) {
      this.stand(s, q);
      return;
    }
    if (a === goal || navSees(n, grid, a, goal, goal, MOTION.sightSubs)) {
      s.wx[q] = s.gx[q]!;
      s.wy[q] = s.gy[q]!;
      return;
    }
    const f = this.field(g, n, grid, goal);
    if (f[a] === 0) {
      // A seed that cannot see the goal still heads for it, so it never stands in the goal's terminal cell for good.
      s.wx[q] = s.gx[q]!;
      s.wy[q] = s.gy[q]!;
      return;
    }
    let c = a;
    let best = -1;
    for (let k = 0; k < MOTION.lookaheadSubs; k++) {
      const here = f[c]!;
      let next = -1;
      let nextD = UNREACHED;
      for (let d = 0; d < 4; d++) {
        const m = neighbour(n, c, d);
        if (m < 0) continue;
        const dm = f[m]!;
        if (dm >= here || dm >= nextD || !navStep(n, grid, c, d, goal)) continue;
        next = m;
        nextD = dm;
      }
      if (next < 0) break;
      if (best >= 0 && !navSees(n, grid, a, next, goal, MOTION.sightSubs)) break;
      best = next;
      c = next;
    }
    if (best < 0) {
      this.stand(s, q);
      return;
    }
    const bx = best % n.w;
    const by = (best - bx) / n.w;
    // A small personal offset inside the sub cell, so walkers do not all pass through its centre.
    const jx = (((s.seed[q]! >>> 8) & 255) / 255 - 0.5) * MOTION.waypointJitterM;
    const jy = (((s.seed[q]! >>> 16) & 255) / 255 - 0.5) * MOTION.waypointJitterM;
    s.wx[q] = (n.x0 + bx + 0.5) * STEP + jx;
    s.wy[q] = (n.y0 + by + 0.5) * STEP + jy;
  }

  /** Steps passenger q toward its waypoint, pushed apart from its neighbours, and stops it at every sub cell it may not enter. */
  private move(s: PassengerStore, q: number, g: number, grid: TerminalGrid, n: NavGrid, sepTurn: boolean): void {
    const x = s.x[q]!;
    const y = s.y[q]!;
    const gdx = s.gx[q]! - x;
    const gdy = s.gy[q]! - y;
    const dg2 = gdx * gdx + gdy * gdy;
    const mode = s.mode[q]!;
    const free = mode === WALKING || mode === DWELLING;
    let mx = 0;
    let my = 0;
    if (dg2 <= (mode === DWELLING ? SETTLE_DWELL2 : ARRIVE2)) {
      if (mode !== DWELLING) {
        s.x[q] = s.gx[q]!;
        s.y[q] = s.gy[q]!;
      }
      s.heading[q] = s.gHead[q]!;
      if (mode !== DWELLING) return;
    } else {
      const tx = s.wx[q]! - x;
      const ty = s.wy[q]! - y;
      const dw = Math.sqrt(tx * tx + ty * ty);
      // On its waypoint it waits for its next plan: one that cannot reach its goal must not search again every tick.
      if (dw < WAYPOINT_EPS_M) return;
      const dg = Math.sqrt(dg2);
      const catchUp = Math.min(MOTION.catchUpMax, 1 + Math.max(0, dg - MOTION.catchUpDistM) / MOTION.catchUpDistM);
      const reach = s.speed[q]! * catchUp * TICK_SECONDS;
      // A waiting passenger is drawn back only into its settle ring, so it never fights a neighbour on the same spot.
      const len = mode === DWELLING ? Math.min(dw, reach, dg - SETTLE_DWELL_IN) : Math.min(dw, reach);
      mx = (tx / dw) * len;
      my = (ty / dw) * len;
      if (dw <= reach && (s.wx[q] !== s.gx[q] || s.wy[q] !== s.gy[q])) this.plan(s, q, g, grid, n);
    }
    // Walkers keep their distance every sepEvery ticks, waiting passengers on every tick they move.
    if (free && (mode === DWELLING || sepTurn)) {
      const sep = this.push(s, q, grid, g, x, y);
      if (mode === DWELLING && sep === 0 && mx === 0 && my === 0) return;
      mx += this.px;
      my += this.py;
    }
    this.slide(s, q, n, grid, x + mx, y + my);
    const ex = s.x[q]! - x;
    const ey = s.y[q]! - y;
    if (ex * ex + ey * ey > MOTION.stillM * MOTION.stillM) s.heading[q] = stepHeading(ex, ey);
    else if (mx === 0 && my === 0) s.heading[q] = s.gHead[q]!;
  }

  private px = 0;
  private py = 0;

  /** Sums the push of the neighbours closer than separationM into px and py, capped. Returns how many pushed. */
  private push(s: PassengerStore, q: number, grid: TerminalGrid, g: number, x: number, y: number): number {
    this.px = 0;
    this.py = 0;
    const W = grid.w;
    const cx = Math.floor(x / CELL) - grid.x0;
    const cy = Math.floor(y / CELL) - grid.y0;
    let count = 0;
    let near2 = Infinity;
    let nearX = 0;
    let nearY = 0;
    let scanned = 0;
    scan: for (let oy = -1; oy <= 1; oy++) {
      const ny = cy + oy;
      if (ny < 0 || ny >= grid.h) continue;
      for (let ox = -1; ox <= 1; ox++) {
        const nx = cx + ox;
        if (nx < 0 || nx >= W) continue;
        for (let j = this.head[this.base[g]! + ny * W + nx]!; j >= 0; j = this.link[j]!) {
          if (j === q) continue;
          if (scanned++ === MOTION.sepScan) break scan;
          const dx = x - s.x[j]!;
          const dy = y - s.y[j]!;
          const d2 = dx * dx + dy * dy;
          if (d2 >= SEP2) continue;
          count++;
          if (d2 < near2) {
            near2 = d2;
            nearX = dx;
            nearY = dy;
          }
          if (d2 < SAME_SPOT2) {
            // Two on one spot step apart by slot order, so the result never depends on float noise.
            this.px += q < j ? MOTION.sepMaxM : -MOTION.sepMaxM;
            continue;
          }
          const d = Math.sqrt(d2);
          const f = ((MOTION.separationM - d) / d) * MOTION.sepGain;
          this.px += dx * f;
          this.py += dy * f;
        }
      }
    }
    // A push that nearly cancels (a walker between two others) is replaced by a side step, so the pair still comes apart.
    if (count > 0 && this.px * this.px + this.py * this.py < (MOTION.sideStepShare * MOTION.sepMaxM) ** 2) {
      const side = (q & 1) === 0 ? MOTION.sepMaxM : -MOTION.sepMaxM;
      if (Math.abs(nearX) >= Math.abs(nearY)) this.py += side;
      else this.px += side;
    }
    const p2 = this.px * this.px + this.py * this.py;
    if (p2 > MOTION.sepMaxM * MOTION.sepMaxM) {
      const k = MOTION.sepMaxM / Math.sqrt(p2);
      this.px *= k;
      this.py *= k;
    }
    return count;
  }

  /**
   * Moves q to (nx, ny), one axis at a time. A step into a sub cell it may not enter stops the centre one body radius
   * short of the shared edge, so it slides along the obstacle. In its goal sub cell only the centre is held.
   */
  private slide(s: PassengerStore, q: number, n: NavGrid, grid: TerminalGrid, nx: number, ny: number): void {
    const goal = navIndex(n, s.gx[q]!, s.gy[q]!);
    const cur = navIndex(n, s.x[q]!, s.y[q]!);
    if (cur < 0) {
      s.x[q] = nx;
      s.y[q] = ny;
      return;
    }
    let sx = cur % n.w;
    let sy = (cur - sx) / n.w;
    nx = axisMove(n, grid, goal, sx, sy, true, s.x[q]!, nx);
    sx = Math.floor(nx / STEP) - n.x0;
    ny = axisMove(n, grid, goal, sx, sy, false, s.y[q]!, ny);
    sy = Math.floor(ny / STEP) - n.y0;
    const at = sy * n.w + sx;
    if (at !== goal) {
      // Keep a body radius from every edge of this sub cell that leads where it may not go.
      const left = (n.x0 + sx) * STEP;
      const top = (n.y0 + sy) * STEP;
      if (nx - left < RADIUS && !navStep(n, grid, at, 0, goal)) nx = left + RADIUS;
      if (left + STEP - nx < RADIUS && !navStep(n, grid, at, 1, goal)) nx = left + STEP - RADIUS;
      if (ny - top < RADIUS && !navStep(n, grid, at, 2, goal)) ny = top + RADIUS;
      if (top + STEP - ny < RADIUS && !navStep(n, grid, at, 3, goal)) ny = top + STEP - RADIUS;
    }
    s.x[q] = nx;
    s.y[q] = ny;
  }

  /** The flow field of goal sub cell `goal` on grid g, filled on first use and kept until the walk graphs change. */
  private field(g: number, n: NavGrid, grid: TerminalGrid, goal: number): Uint16Array {
    const set = this.fields[g]!;
    set.clock++;
    const key = fieldKey(n, goal);
    let slot = -1;
    let oldest = 0;
    for (let i = 0; i < set.key.length; i++) {
      if (set.key[i] === key) {
        set.stamp[i] = set.clock;
        return set.dist[i]!;
      }
      if (slot < 0 || set.stamp[i]! < oldest) {
        slot = i;
        oldest = set.stamp[i]!;
      }
    }
    const dist = set.dist[slot]!;
    fillNavField(n, grid, goal, dist, this.queue);
    set.key[slot] = key;
    set.stamp[slot] = set.clock;
    return dist;
  }
}

/** True when passenger q is still on its way to its goal, so it is drawn walking. Reads only the saved state. */
export function walkingTo(s: PassengerStore, q: number): boolean {
  const dx = s.gx[q]! - s.x[q]!;
  const dy = s.gy[q]! - s.y[q]!;
  return dx * dx + dy * dy > (s.mode[q] === DWELLING ? SETTLE_DWELL2 : ARRIVE2);
}

/** Array cell of the point (x, y) in metres of a grid's logical frame, -1 off the grid. */
export function cellOf(grid: TerminalGrid, x: number, y: number): number {
  const ax = Math.floor(x / CELL) - grid.x0;
  const ay = Math.floor(y / CELL) - grid.y0;
  return ax < 0 || ay < 0 || ax >= grid.w || ay >= grid.h ? -1 : ay * grid.w + ax;
}

/** True on floor a passenger may stand on: no prop, travelator or fixture. */
export function open(grid: TerminalGrid, wg: WalkGraph, c: number): boolean {
  return grid.floor[c]! > 0 && wg.blocked[c] === 0 && grid.fixture[c] === 0;
}

/**
 * True when a passenger can walk straight from the centre of array cell a to the centre of b, at most `max` cells
 * apart: every cell edge the line crosses lets a passenger through that way, and every cell it enters before b is open
 * floor. A line through a cell corner needs both cells beside it.
 */
export function sees(grid: TerminalGrid, wg: WalkGraph, a: number, b: number, max: number): boolean {
  const W = grid.w;
  const ax = a % W;
  const ay = (a - ax) / W;
  const bx = b % W;
  const by = (b - bx) / W;
  const nx = Math.abs(bx - ax);
  const ny = Math.abs(by - ay);
  if (nx > max || ny > max) return false;
  const sx = bx < ax ? -1 : 1;
  const sy = by < ay ? -1 : 1;
  const dirX = sx < 0 ? 0 : 1;
  const dirY = sy < 0 ? 2 : 3;
  let x = ax;
  let y = ay;
  let ix = 0;
  let iy = 0;
  while (ix < nx || iy < ny) {
    const p = (1 + 2 * ix) * ny;
    const r = (1 + 2 * iy) * nx;
    if (p === r) {
      if (
        !pass(grid, wg, b, x, y, dirX) ||
        !pass(grid, wg, b, x + sx, y, dirY) ||
        !pass(grid, wg, b, x, y, dirY) ||
        !pass(grid, wg, b, x, y + sy, dirX)
      ) {
        return false;
      }
      x += sx;
      y += sy;
      ix++;
      iy++;
    } else if (p < r) {
      if (!pass(grid, wg, b, x, y, dirX)) return false;
      x += sx;
      ix++;
    } else {
      if (!pass(grid, wg, b, x, y, dirY)) return false;
      y += sy;
      iy++;
    }
  }
  return true;
}

/** True when a passenger may cross the edge of array cell (cx, cy) in direction d into a cell that is b or open floor. */
function pass(grid: TerminalGrid, wg: WalkGraph, b: number, cx: number, cy: number, d: number): boolean {
  if ((stepAud(wg.access, grid, cx, cy, d) & AUD.Pax) === 0) return false;
  const c = (cy + DY[d]!) * grid.w + cx + DX[d]!;
  return c === b || open(grid, wg, c);
}

/** Array sub cell next to s in direction d (-x, +x, -y, +y), -1 off the grid. */
function neighbour(n: NavGrid, s: number, d: number): number {
  const sx = s % n.w;
  const sy = (s - sx) / n.w;
  const nx = sx + DX[d]!;
  const ny = sy + DY[d]!;
  return nx < 0 || ny < 0 || nx >= n.w || ny >= n.h ? -1 : ny * n.w + nx;
}

/** True when a walker may step out of sub cell s in direction d as far as the zone access of the cell edges goes. */
function crossOk(n: NavGrid, grid: TerminalGrid, s: number, d: number): boolean {
  const sx = s % n.w;
  const sy = (s - sx) / n.w;
  const cx = Math.floor(sx / NAV_SUB);
  const cy = Math.floor(sy / NAV_SUB);
  if (cx === Math.floor((sx + DX[d]!) / NAV_SUB) && cy === Math.floor((sy + DY[d]!) / NAV_SUB)) return true;
  return (stepAud(n.access, grid, cx, cy, d) & AUD.Pax) !== 0;
}

/**
 * True when a walker heading for sub cell `goal` may enter sub cell t. Hard never; a prop sub cell only as the goal or
 * when the goal has the same owner (one seating body or blocking prop); a queue lane sub cell only as the goal; anything
 * else, a fixture walk mask included, always: the zone access of the cell edges makes a transition one way.
 */
export function navEnter(n: NavGrid, t: number, goal: number): boolean {
  if (n.kind[t] === NAV.Hard) return false;
  if (n.kind[t] === NAV.Prop) return t === goal || (n.owner[t] !== -1 && goal >= 0 && n.owner[goal] === n.owner[t]);
  return n.lane[t]! < 0 || t === goal;
}

/**
 * True when a walker in sub cell s, heading for sub cell `goal`, may step in direction d (0 -x, 1 +x, 2 -y, 3 +y): the
 * neighbour is on the grid, the zone access lets a passenger across a terminal cell edge, and the neighbour may be entered.
 * Leaving any sub cell onto an enterable one is allowed, so an edit never traps a walker.
 */
export function navStep(n: NavGrid, grid: TerminalGrid, s: number, d: number, goal: number): boolean {
  const m = neighbour(n, s, d);
  return m >= 0 && crossOk(n, grid, s, d) && navEnter(n, m, goal);
}

/** True when sub cell s is plain: open floor outside every walk mask and queue lane. */
function plain(n: NavGrid, s: number): boolean {
  return n.kind[s] === NAV.Open && n.owner[s] === -1 && n.lane[s]! < 0;
}

/** Cache key of the flow field of goal sub cell `goal`: its terminal cell when plain, else the sub cell itself. */
function fieldKey(n: NavGrid, goal: number): number {
  return plain(n, goal) ? navCellOf(n, goal) : (n.w / NAV_SUB) * (n.h / NAV_SUB) + goal;
}

/**
 * Fills dist with the sub cell steps from every sub cell to the goal, UNREACHED where it cannot be reached. A plain goal
 * seeds every plain sub cell of its terminal cell, any other goal seeds itself. The step into a seed checks only the
 * zone access, so walkers come up beside a goal they may not enter.
 */
export function fillNavField(n: NavGrid, grid: TerminalGrid, goal: number, dist: Uint16Array, queue: Int32Array): void {
  dist.fill(UNREACHED);
  let tail = 0;
  if (plain(n, goal)) {
    const gx = goal % n.w;
    const gy = (goal - gx) / n.w;
    const x0 = Math.floor(gx / NAV_SUB) * NAV_SUB;
    const y0 = Math.floor(gy / NAV_SUB) * NAV_SUB;
    for (let j = 0; j < NAV_SUB; j++) {
      for (let i = 0; i < NAV_SUB; i++) {
        const c = (y0 + j) * n.w + x0 + i;
        if (!plain(n, c)) continue;
        dist[c] = 0;
        queue[tail++] = c;
      }
    }
  } else {
    dist[goal] = 0;
    queue[tail++] = goal;
  }
  let head = 0;
  while (head < tail) {
    const c = queue[head++]!;
    const dc = dist[c]!;
    if (dc >= UNREACHED - 1) continue;
    for (let d = 0; d < 4; d++) {
      const m = neighbour(n, c, d);
      if (m < 0 || dist[m] !== UNREACHED) continue;
      // The walker steps from m to c, the other way along this edge.
      if (dc === 0 ? !crossOk(n, grid, m, d ^ 1) : !navStep(n, grid, m, d ^ 1, goal)) continue;
      dist[m] = dc + 1;
      queue[tail++] = m;
    }
  }
}

/**
 * True when a walker can go straight from the centre of sub cell a to the centre of b, at most `max` sub cells apart on
 * either axis: every step along the line is a `navStep` toward `goal`. A line through a corner needs both routes beside it.
 */
export function navSees(n: NavGrid, grid: TerminalGrid, a: number, b: number, goal: number, max: number): boolean {
  const ax = a % n.w;
  const ay = (a - ax) / n.w;
  const bx = b % n.w;
  const by = (b - bx) / n.w;
  const nx = Math.abs(bx - ax);
  const ny = Math.abs(by - ay);
  if (nx > max || ny > max) return false;
  const sx = bx < ax ? -1 : 1;
  const sy = by < ay ? -1 : 1;
  const dirX = sx < 0 ? 0 : 1;
  const dirY = sy < 0 ? 2 : 3;
  const W = n.w;
  let x = ax;
  let y = ay;
  let ix = 0;
  let iy = 0;
  while (ix < nx || iy < ny) {
    const p = (1 + 2 * ix) * ny;
    const r = (1 + 2 * iy) * nx;
    if (p === r) {
      if (
        !navStep(n, grid, y * W + x, dirX, goal) ||
        !navStep(n, grid, y * W + x + sx, dirY, goal) ||
        !navStep(n, grid, y * W + x, dirY, goal) ||
        !navStep(n, grid, (y + sy) * W + x, dirX, goal)
      ) {
        return false;
      }
      x += sx;
      y += sy;
      ix++;
      iy++;
    } else if (p < r) {
      if (!navStep(n, grid, y * W + x, dirX, goal)) return false;
      x += sx;
      ix++;
    } else {
      if (!navStep(n, grid, y * W + x, dirY, goal)) return false;
      y += sy;
      iy++;
    }
  }
  return true;
}

/**
 * One axis of a slide: moves the centre from `pos` to `target` along x (horizontal) or y inside sub cell (sx, sy). The
 * centre and its leading point, one body radius ahead, may only enter a sub cell `navStep` allows, never skip one;
 * otherwise the centre stops one body radius short of the shared edge. Inside its goal sub cell only the centre is held.
 */
function axisMove(n: NavGrid, grid: TerminalGrid, goal: number, sx: number, sy: number, horizontal: boolean, pos: number, target: number): number {
  if (target === pos) return target;
  const sign = target > pos ? 1 : -1;
  const d = (horizontal ? 0 : 2) + (sign > 0 ? 1 : 0);
  const origin = horizontal ? n.x0 : n.y0;
  const here = horizontal ? sx : sy;
  const cell = sy * n.w + sx;
  let far = Math.floor(target / STEP) - origin;
  if (cell !== goal) {
    const lead = Math.floor((target + sign * RADIUS) / STEP) - origin;
    far = sign > 0 ? Math.max(far, lead) : Math.min(far, lead);
  }
  if ((far - here) * sign <= 0) return target;
  if (far - here === sign && navStep(n, grid, cell, d, goal)) return target;
  const limit = (here + origin + (sign > 0 ? 1 : 0)) * STEP - sign * RADIUS;
  return sign > 0 ? Math.min(target, limit) : Math.max(target, limit);
}
