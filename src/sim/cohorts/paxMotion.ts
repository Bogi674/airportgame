import { PROFILES } from '@data/index';
import { TERMINAL_CELL_M, type TerminalGrid } from '@shared/business';
import { SOLID_WALL } from '@shared/openings';
import { AUD, stepAud } from '@shared/terminalZones';
import { TRAVELATOR } from '@shared/travelator';
import { TICK_SECONDS } from '@shared/time';
import { atan2Det, TWO_PI } from '@shared/trig';
import { HEADING_STEPS } from '@shared/snapshot';
import type { WalkGraph } from '../terminal/walkGraph';
import { PAX_MODE, type PassengerStore } from './passengers';

const MOTION = PROFILES.paxMotion;
const CELL = TERMINAL_CELL_M;
/** Column and row step of the four edge directions, in the order stepAud takes them: -x, +x, -y, +y. */
const DX = Int8Array.of(-1, 1, 0, 0);
const DY = Int8Array.of(0, 0, -1, 1);
/** How far inside a cell a position stops when an edge blocks it, in metres. */
const EDGE_EPS = 0.01;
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

/** Flow fields of one grid: cell steps to a goal cell, -1 where it cannot be reached. Reused least recently used. */
interface FieldSet {
  goal: Int32Array;
  stamp: Int32Array;
  dist: Int32Array[];
  clock: number;
}

/** Heading byte of the step (ex, ey) in the grid frame. */
export function stepHeading(ex: number, ey: number): number {
  return Math.round((atan2Det(ey, ex) * HEADING_STEPS) / TWO_PI) & (HEADING_STEPS - 1);
}

/**
 * Moves the passengers toward their goals (PX7). Placement in the cohorts writes a goal per passenger; every tick each
 * shown passenger steps toward its waypoint at its own speed and crosses a cell edge only where the zone access lets
 * a passenger through, so nobody walks through a wall, a prop or a closed zone edge, and slides along the wall instead.
 * Waypoints are the goal itself when it is in sight, else a cell down the cached flow field of the goal's cell, as far
 * as the passenger can see. A spatial hash keeps walkers apart. Every value here is derived, so a restore rebuilds it.
 */
export class PaxMotion {
  private fields: FieldSet[] = [];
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

  /** Drops every flow field when the walk graphs changed, and sizes the hash for the grids. */
  sync(version: number, grids: readonly TerminalGrid[]): void {
    if (version === this.version && grids.length === this.gridCount) return;
    this.version = version;
    this.gridCount = grids.length;
    this.fields = grids.map((grid) => ({
      goal: new Int32Array(MOTION.fieldCache).fill(-1),
      stamp: new Int32Array(MOTION.fieldCache),
      dist: Array.from({ length: MOTION.fieldCache }, () => new Int32Array(grid.w * grid.h)),
      clock: 0,
    }));
    this.base = new Int32Array(grids.length + 1);
    let largest = 0;
    for (let g = 0; g < grids.length; g++) {
      const n = grids[g]!.w * grids[g]!.h;
      this.base[g + 1] = this.base[g]! + n;
      largest = Math.max(largest, n);
    }
    this.head = new Int32Array(this.base[grids.length]!);
    if (this.queue.length < largest) this.queue = new Int32Array(largest);
  }

  /** One tick of movement for every shown passenger. `tick` picks the passengers whose waypoint is planned again. */
  step(tick: number, s: PassengerStore, grids: readonly TerminalGrid[], wgs: readonly WalkGraph[]): void {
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
      const wg = wgs[g];
      if (!grid || !wg) continue;
      if (q % MOTION.replanTicks === r) this.plan(s, q, g, grid, wg);
      this.move(s, q, g, grid, wg, (q + sepTurn) % MOTION.sepEvery === 0);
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

  /** Picks the waypoint of passenger q: its goal when in sight, else the farthest cell in sight down the goal's flow field. */
  private plan(s: PassengerStore, q: number, g: number, grid: TerminalGrid, wg: WalkGraph): void {
    const a = cellOf(grid, s.x[q]!, s.y[q]!);
    const b = cellOf(grid, s.gx[q]!, s.gy[q]!);
    if (a < 0) {
      this.snap(s, q);
      return;
    }
    if (b < 0) {
      this.stand(s, q);
      return;
    }
    if (a === b || sees(grid, wg, a, b, MOTION.sightCells)) {
      s.wx[q] = s.gx[q]!;
      s.wy[q] = s.gy[q]!;
      return;
    }
    const f = this.field(g, grid, wg, b);
    const W = grid.w;
    let c = a;
    let best = -1;
    for (let k = 0; k < MOTION.lookaheadCells; k++) {
      const cx = c % W;
      const cy = (c - cx) / W;
      const here = f[c]!;
      let next = -1;
      let nextD = 0;
      for (let d = 0; d < 4; d++) {
        const nx = cx + DX[d]!;
        const ny = cy + DY[d]!;
        if (nx < 0 || ny < 0 || nx >= W || ny >= grid.h) continue;
        const n = ny * W + nx;
        const dn = f[n]!;
        if (dn < 0 || (here >= 0 && dn >= here) || (next >= 0 && dn >= nextD)) continue;
        if (!canStep(grid, wg, cx, cy, d, b, c)) continue;
        next = n;
        nextD = dn;
      }
      if (next < 0) break;
      if (best >= 0 && !sees(grid, wg, a, next, MOTION.sightCells)) break;
      best = next;
      c = next;
    }
    if (best < 0) {
      this.stand(s, q);
      return;
    }
    const bx = best % W;
    const by = (best - bx) / W;
    // A small personal offset inside the cell, so walkers do not all pass through its centre.
    const jx = (((s.seed[q]! >>> 8) & 255) / 255 - 0.5) * MOTION.waypointJitterM;
    const jy = (((s.seed[q]! >>> 16) & 255) / 255 - 0.5) * MOTION.waypointJitterM;
    s.wx[q] = (grid.x0 + bx + 0.5) * CELL + jx;
    s.wy[q] = (grid.y0 + by + 0.5) * CELL + jy;
  }

  /** Steps passenger q toward its waypoint, pushed apart from its neighbours, and stops it at every closed cell edge. */
  private move(s: PassengerStore, q: number, g: number, grid: TerminalGrid, wg: WalkGraph, sepTurn: boolean): void {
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
      if (dw <= reach && (s.wx[q] !== s.gx[q] || s.wy[q] !== s.gy[q])) this.plan(s, q, g, grid, wg);
    }
    // Walkers keep their distance every sepEvery ticks, waiting passengers on every tick they move.
    if (free && (mode === DWELLING || sepTurn)) {
      const sep = this.push(s, q, grid, g, x, y);
      if (mode === DWELLING && sep === 0 && mx === 0 && my === 0) return;
      mx += this.px;
      my += this.py;
    }
    this.slide(s, q, grid, wg, x + mx, y + my);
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

  /** Moves q to (nx, ny), one axis at a time, stopping just inside its cell at an edge it may not cross. */
  private slide(s: PassengerStore, q: number, grid: TerminalGrid, wg: WalkGraph, nx: number, ny: number): void {
    const goal = cellOf(grid, s.gx[q]!, s.gy[q]!);
    let lx = Math.floor(s.x[q]! / CELL);
    const ly = Math.floor(s.y[q]! / CELL);
    let tx = Math.floor(nx / CELL);
    if (tx !== lx) {
      const d = tx > lx ? 1 : 0;
      const ax = lx - grid.x0;
      const ay = ly - grid.y0;
      if (Math.abs(tx - lx) > 1 || !canStep(grid, wg, ax, ay, d, goal, ay * grid.w + ax)) {
        nx = d === 1 ? (lx + 1) * CELL - EDGE_EPS : lx * CELL + EDGE_EPS;
        tx = lx;
      }
      lx = tx;
    }
    const ty = Math.floor(ny / CELL);
    if (ty !== ly) {
      const d = ty > ly ? 3 : 2;
      const ax = lx - grid.x0;
      const ay = ly - grid.y0;
      if (Math.abs(ty - ly) > 1 || !canStep(grid, wg, ax, ay, d, goal, ay * grid.w + ax)) {
        ny = d === 3 ? (ly + 1) * CELL - EDGE_EPS : ly * CELL + EDGE_EPS;
      }
    }
    s.x[q] = nx;
    s.y[q] = ny;
  }

  /** The flow field of goal cell b on grid g, filled on first use and kept until the walk graphs change. */
  private field(g: number, grid: TerminalGrid, wg: WalkGraph, b: number): Int32Array {
    const set = this.fields[g]!;
    set.clock++;
    let slot = -1;
    let oldest = 0;
    for (let i = 0; i < set.goal.length; i++) {
      if (set.goal[i] === b) {
        set.stamp[i] = set.clock;
        return set.dist[i]!;
      }
      if (slot < 0 || set.stamp[i]! < oldest) {
        slot = i;
        oldest = set.stamp[i]!;
      }
    }
    const dist = set.dist[slot]!;
    fillField(grid, wg, b, dist, this.queue);
    set.goal[slot] = b;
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
 * True when a passenger in array cell (ax, ay), heading for goal cell `goal`, may step across the edge in direction d.
 * The zone access must let a passenger through that way. A non-open cell is entered only when it is the goal, or
 * when the walker is in a fixture cell or heads for one and the cell is a fixture cell (served at a desk, through a security lane). A travelator is ridden only toward a goal on a belt.
 */
export function canStep(grid: TerminalGrid, wg: WalkGraph, ax: number, ay: number, d: number, goal: number, cur: number): boolean {
  const W = grid.w;
  const nx = ax + DX[d]!;
  const ny = ay + DY[d]!;
  if (nx < 0 || ny < 0 || nx >= W || ny >= grid.h) return false;
  const n = ny * W + nx;
  if ((stepAud(wg.access, grid, ax, ay, d) & AUD.Pax) !== 0) {
    if (open(grid, wg, n)) return true;
    // The goal cell is entered; so is a fixture cell from a fixture cell (a lane), never a prop or bare edge.
    if (n === goal || (grid.fixture[cur] !== 0 && grid.fixture[n] !== 0)) return true;
    // A goal inside a fixture lets the walker through the fixture's own cells, never through a prop.
    return grid.fixture[n] !== 0 && goal >= 0 && grid.fixture[goal] !== 0;
  }
  const wall = d === 0 ? grid.vWall[ay * (W + 1) + ax]! : d === 1 ? grid.vWall[ay * (W + 1) + ax + 1]! : d === 2 ? grid.hWall[ay * W + ax]! : grid.hWall[(ay + 1) * W + ax]!;
  // A blocked cell (seat, prop) has no zone access around it: the goal on one is entered, and a walker on one leaves it, past no wall.
  const blocked = wg.blocked[cur] === 1 || wg.blocked[n] === 1;
  if (blocked && grid.floor[n]! > 0 && SOLID_WALL[wall] !== 1 && ((n === goal && !open(grid, wg, n)) || (!open(grid, wg, cur) && open(grid, wg, n)))) return true;
  const onBelt = grid.fixture[cur] === TRAVELATOR;
  const toBelt = grid.fixture[n] === TRAVELATOR;
  if (!onBelt && !(toBelt && goal >= 0 && grid.fixture[goal] === TRAVELATOR)) return false;
  if (grid.floor[n]! <= 0 || (!toBelt && !open(grid, wg, n))) return false;
  return SOLID_WALL[wall] !== 1;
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

/** Fills dist with the cell steps from every cell to goal b over open floor, -1 where b cannot be reached. */
export function fillField(grid: TerminalGrid, wg: WalkGraph, b: number, dist: Int32Array, queue: Int32Array): void {
  const W = grid.w;
  dist.fill(-1);
  dist[b] = 0;
  let head = 0;
  let tail = 0;
  queue[tail++] = b;
  while (head < tail) {
    const c = queue[head++]!;
    const cx = c % W;
    const cy = (c - cx) / W;
    for (let d = 0; d < 4; d++) {
      const nx = cx + DX[d]!;
      const ny = cy + DY[d]!;
      if (nx < 0 || ny < 0 || nx >= W || ny >= grid.h) continue;
      const n = ny * W + nx;
      if (dist[n] !== -1 || grid.floor[n]! <= 0 || wg.blocked[n] !== 0) continue;
      // The step from n to c runs the other way along this edge.
      if (!canStep(grid, wg, nx, ny, d ^ 1, b, n)) continue;
      dist[n] = dist[c]! + 1;
      queue[tail++] = n;
    }
  }
}
