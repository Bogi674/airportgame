import { PROFILES } from '@data/index';
import { TERMINAL_CELL_M, type TerminalGrid } from '@shared/business';
import { PROP_STEP_M } from '@shared/props';
import { AUD, stepAud } from '@shared/terminalZones';
import { MOUTH_BACK_M, lineMouth, linePoint, lineProject } from '@shared/queueLines';
import { TICK_SECONDS } from '@shared/time';
import { atan2Det, TWO_PI } from '@shared/trig';
import { HEADING_STEPS } from '@shared/snapshot';
import { NAV, NAV_SUB, buildNavGrid, navCellOf, navIndex, navPlain, navStandAt, type NavGrid } from '../terminal/navGrid';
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
/** Side in sub cells of the square span a flow field covers. */
const SPAN_SIDE = 2 * MOTION.fieldRadiusSubs + 1;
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
const QUEUED = PAX_MODE.Queued;
const SERVED = PAX_MODE.Served;
/** A follower within this arc of the head, in metres, counts as at the head. */
const HEAD_EPS_M = 1e-4;
/** Offset in metres of the four probes that find the lane sub cells touching a point on a sub cell border. */
const LANE_PROBE_M = 0.05;
const PROBE_DX = Float64Array.of(0, -LANE_PROBE_M, LANE_PROBE_M, -LANE_PROBE_M, LANE_PROBE_M);
const PROBE_DY = Float64Array.of(0, -LANE_PROBE_M, -LANE_PROBE_M, LANE_PROBE_M, LANE_PROBE_M);

/**
 * Array sub cell holding a queue lane at the point (x, y), -1 for none: the sub cell under it first, then the ones that
 * touch it, since a drawn line runs on sub cell borders. `want` asks for one line, -1 for any.
 */
function laneCell(n: NavGrid, x: number, y: number, want: number): number {
  for (let i = 0; i < PROBE_DX.length; i++) {
    const c = navIndex(n, x + PROBE_DX[i]!, y + PROBE_DY[i]!);
    if (c >= 0 && n.lane[c]! >= 0 && (want < 0 || n.lane[c] === want)) return c;
  }
  return -1;
}

/** Flow fields of one grid: sub cell steps to a goal, UNREACHED where it cannot be reached. Reused least recently used. */
interface FieldSet {
  key: Int32Array;
  stamp: Int32Array;
  dist: Uint16Array[];
  /** Span of each slot: the part of the grid its distances cover, row stride win.w. */
  win: NavSpan[];
  /** Per slot: 1 when a walk from outside its span reaches it, see fillNavField. */
  open: Uint8Array;
  clock: number;
  /** Fields over the whole grid, for a walker outside its goal's span or reached from it only round the span's edge. */
  wideKey: Int32Array;
  wideStamp: Int32Array;
  wideDist: Uint16Array[];
  wideWin: NavSpan;
}

/** Heading byte of the step (ex, ey) in the grid frame. */
export function stepHeading(ex: number, ey: number): number {
  return Math.round((atan2Det(ey, ex) * HEADING_STEPS) / TWO_PI) & (HEADING_STEPS - 1);
}

/**
 * Moves the passengers toward their goals (PX7, PX9). Placement in the journeys writes a goal per passenger; every tick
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
  /** Scratch of pocketClosed: the search a sub cell was last seen by, and the sub cells to visit. */
  private seen = new Int32Array(0);
  private seenClock = 0;
  private readonly pocket = new Int32Array(MOTION.pocketSubs);
  /** Spatial hash over the array cells of every grid, grid g starting at base[g]. */
  private base = new Int32Array(0);
  private head = new Int32Array(0);
  private readonly link: Int32Array;

  constructor(cap: number) {
    this.link = new Int32Array(cap);
  }

  /**
   * Takes the navigation grids of the walk graphs, or builds them when none are given, and drops every flow field when
   * the walk graphs changed, and sizes the hash.
   */
  sync(version: number, grids: readonly TerminalGrid[], walks?: readonly { nav: NavGrid }[]): void {
    if (version === this.version && grids.length === this.gridCount) return;
    this.version = version;
    this.gridCount = grids.length;
    this.navs = grids.map((grid, g) => walks?.[g]?.nav ?? buildNavGrid(grid));
    this.fields = this.navs.map((n) => ({
      key: new Int32Array(MOTION.fieldCache).fill(-1),
      stamp: new Int32Array(MOTION.fieldCache),
      dist: Array.from({ length: MOTION.fieldCache }, () => new Uint16Array(Math.min(n.w, SPAN_SIDE) * Math.min(n.h, SPAN_SIDE)).fill(UNREACHED)),
      win: Array.from({ length: MOTION.fieldCache }, () => ({ x0: 0, y0: 0, w: 0, h: 0 })),
      open: new Uint8Array(MOTION.fieldCache),
      clock: 0,
      wideKey: new Int32Array(MOTION.wideFieldCache).fill(-1),
      wideStamp: new Int32Array(MOTION.wideFieldCache),
      wideDist: Array.from({ length: MOTION.wideFieldCache }, () => new Uint16Array(n.w * n.h).fill(UNREACHED)),
      wideWin: { x0: 0, y0: 0, w: n.w, h: n.h },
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
    if (this.seen.length < largest) {
      this.seen = new Int32Array(largest);
      this.seenClock = 0;
    }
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
    for (let q = 0; q < hi; q++) {
      if (modes[q] !== FREE && shown[q] !== 0) this.lanes(s, q, grids);
    }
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
      if (mode === FREE || shown[q] === 0 || s.qline[q]! >= 0) continue;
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

  private readonly pt = new Float64Array(4);
  /** Where passenger q aims, in metres, and the sub cell of it: its goal, or the mouth of the lane its goal lies in. */
  private ax = 0;
  private ay = 0;
  private agoal = -1;

  /**
   * Queue lane following (PX9) for passenger q. A follower moves along the polyline of its line by arc distance, toward
   * the arc of its goal (the head when the goal is off the line), never faster than its speed and never back toward the
   * mouth to catch up, and is released at the head when its goal is not on the line. A queuer standing in the lane of
   * its goal attaches to that line.
   */
  private lanes(s: PassengerStore, q: number, grids: readonly TerminalGrid[]): void {
    // Only a follower or a queued or served passenger has a line to follow or attach to.
    const mode = s.mode[q]!;
    if (s.qline[q]! < 0 && mode !== QUEUED && mode !== SERVED) return;
    const g = s.pgrid[q]!;
    const grid = grids[g];
    const n = this.navs[g];
    if (!grid || !n || grid.queueLines.length === 0) {
      s.qline[q] = -1;
      return;
    }
    const x = s.x[q]!;
    const y = s.y[q]!;
    const gc = laneCell(n, s.gx[q]!, s.gy[q]!, -1);
    const goalLane = gc < 0 ? -1 : n.lane[gc]!;
    const li = s.qline[q]!;
    if (li >= 0) {
      if (li < grid.queueLines.length && laneCell(n, x, y, li) >= 0) {
        this.follow(s, q, grid.queueLines[li]!.pts, goalLane === li);
        return;
      }
      s.qline[q] = -1;
    }
    if ((mode !== QUEUED && mode !== SERVED) || goalLane < 0 || laneCell(n, x, y, goalLane) < 0) return;
    const pts = grid.queueLines[goalLane]!.pts;
    s.qline[q] = goalLane;
    s.qs[q] = lineProject(pts, x, y);
    linePoint(pts, s.qs[q]!, this.pt);
    s.x[q] = this.pt[0]!;
    s.y[q] = this.pt[1]!;
    s.wx[q] = s.x[q]!;
    s.wy[q] = s.y[q]!;
  }

  /** One step of follower q along pts toward the arc of its goal, `onLine` telling whether the goal lies on the line. */
  private follow(s: PassengerStore, q: number, pts: readonly number[], onLine: boolean): void {
    const from = s.qs[q]!;
    const target = onLine ? lineProject(pts, s.gx[q]!, s.gy[q]!) : 0;
    const reach = s.speed[q]! * TICK_SECONDS;
    const arc = target >= from ? Math.min(target, from + reach) : Math.max(target, from - reach);
    const ox = s.x[q]!;
    const oy = s.y[q]!;
    linePoint(pts, arc, this.pt);
    s.qs[q] = arc;
    s.x[q] = this.pt[0]!;
    s.y[q] = this.pt[1]!;
    s.wx[q] = s.x[q]!;
    s.wy[q] = s.y[q]!;
    const ex = s.x[q]! - ox;
    const ey = s.y[q]! - oy;
    if (ex * ex + ey * ey > MOTION.stillM * MOTION.stillM) s.heading[q] = stepHeading(ex, ey);
    else if (arc === from) s.heading[q] = s.gHead[q]!;
    if (!onLine && target === 0 && arc <= HEAD_EPS_M) s.qline[q] = -1;
  }

  /** Sets the aim of passenger q: its goal, or the mouth of the queue lane the goal lies in when q does not follow that lane. */
  private aim(s: PassengerStore, q: number, grid: TerminalGrid, n: NavGrid): void {
    this.ax = s.gx[q]!;
    this.ay = s.gy[q]!;
    this.agoal = navIndex(n, this.ax, this.ay);
    if (grid.queueLines.length === 0) return;
    const gc = laneCell(n, this.ax, this.ay, -1);
    if (gc < 0) return;
    const li = n.lane[gc]!;
    if (s.qline[q] === li) return;
    lineMouth(grid.queueLines[li]!.pts, MOUTH_BACK_M, this.pt);
    this.ax = this.pt[0]!;
    this.ay = this.pt[1]!;
    const mc = laneCell(n, this.ax, this.ay, li);
    this.agoal = mc >= 0 ? mc : navIndex(n, this.ax, this.ay);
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
    this.aim(s, q, grid, n);
    const a = navIndex(n, s.x[q]!, s.y[q]!);
    const goal = this.agoal;
    if (a < 0) {
      this.snap(s, q);
      return;
    }
    if (goal < 0) {
      this.stand(s, q);
      return;
    }
    if (a === goal || navSees(n, grid, a, goal, goal, MOTION.sightSubs)) {
      s.wx[q] = this.ax;
      s.wy[q] = this.ay;
      return;
    }
    // A walker's field is keyed by the goal's terminal cell, so a route point over a desk or a lane does not stall it.
    this.field(g, n, grid, goal, s.mode[q] === WALKING);
    // Outside the span of the goal's field, or where its only route leaves the span, the field over the whole grid
    // leads; a field no walk enters from outside its span already holds every walk to the goal.
    const walking = s.mode[q] === WALKING;
    if (this.fieldAt(a) === UNREACHED && this.fopen && !this.pocketClosed(n, grid, a, seedsByCell(n, goal, walking) ? -1 : goal)) {
      this.wideField(g, n, grid, goal, walking);
    }
    if (this.fieldAt(a) === UNREACHED) {
      // No walk joins the walker to its goal: it heads straight for it, the slide handling walls.
      s.wx[q] = this.ax;
      s.wy[q] = this.ay;
      return;
    }
    if (this.fieldAt(a) === 0) {
      // A seed that cannot see the goal still heads for it, so it never stands in the goal's terminal cell for good.
      s.wx[q] = this.ax;
      s.wy[q] = this.ay;
      return;
    }
    let c = a;
    let best = -1;
    for (let k = 0; k < MOTION.lookaheadSubs; k++) {
      const here = this.fieldAt(c);
      let next = -1;
      let nextD = UNREACHED;
      for (let d = 0; d < 4; d++) {
        const m = neighbour(n, c, d);
        if (m < 0) continue;
        const dm = this.fieldAt(m);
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
    this.aim(s, q, grid, n);
    const x = s.x[q]!;
    const y = s.y[q]!;
    const gdx = this.ax - x;
    const gdy = this.ay - y;
    const dg2 = gdx * gdx + gdy * gdy;
    const mode = s.mode[q]!;
    const free = mode === WALKING || mode === DWELLING;
    let mx = 0;
    let my = 0;
    // A walker near its spot checks its neighbours on every tick: a crowded one settles in the ring like a waiting passenger
    // instead of snapping onto a spot another stands on.
    let pushed = false;
    let crowded = false;
    if (mode === WALKING && dg2 <= SETTLE_DWELL2) {
      crowded = this.push(s, q, grid, g, x, y) > 0 || this.held;
      pushed = true;
    }
    if (dg2 <= (mode === DWELLING ? SETTLE_DWELL2 : ARRIVE2)) {
      if (mode !== DWELLING && !crowded) {
        s.x[q] = this.ax;
        s.y[q] = this.ay;
      }
      s.heading[q] = s.gHead[q]!;
      if (mode !== DWELLING && !crowded) return;
    } else {
      const tx = s.wx[q]! - x;
      const ty = s.wy[q]! - y;
      const dw = Math.sqrt(tx * tx + ty * ty);
      // On its waypoint it waits for its next plan: one that cannot reach its goal must not search again every tick.
      if (dw < WAYPOINT_EPS_M) return;
      const dg = Math.sqrt(dg2);
      const catchUp = Math.min(MOTION.catchUpMax, 1 + Math.max(0, dg - MOTION.catchUpDistM) / MOTION.catchUpDistM);
      const reach = s.speed[q]! * catchUp * TICK_SECONDS;
      // A waiting or crowded passenger is drawn back only into its settle ring, so it never fights a neighbour on the same spot.
      const ring = Math.min(dw, reach, dg - SETTLE_DWELL_IN);
      // A crowded walker backs out of the ring no faster than it walks.
      const len = mode === DWELLING ? ring : crowded ? Math.max(-reach, ring) : Math.min(dw, reach);
      mx = (tx / dw) * len;
      my = (ty / dw) * len;
      if (dw <= reach && (s.wx[q] !== this.ax || s.wy[q] !== this.ay)) this.plan(s, q, g, grid, n);
    }
    // Walkers keep their distance every sepEvery ticks, waiting passengers on every tick they move.
    if (free && (mode === DWELLING || sepTurn || pushed)) {
      const sep = pushed ? (crowded ? 1 : 0) : this.push(s, q, grid, g, x, y);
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
  /** Set by push: another passenger stands within separationM of the aim of q, so q may not step onto it. */
  private held = false;

  /** Sums the push of the neighbours closer than separationM into px and py, capped. Returns how many pushed. */
  private push(s: PassengerStore, q: number, grid: TerminalGrid, g: number, x: number, y: number): number {
    this.px = 0;
    this.py = 0;
    this.held = false;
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
          const ax = s.x[j]! - this.ax;
          const ay = s.y[j]! - this.ay;
          if (ax * ax + ay * ay < SEP2) this.held = true;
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
    const goal = this.agoal;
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

  /** The field read by fieldAt and inField: the slot of the last call to field. */
  private fdist: Uint16Array = new Uint16Array(0);
  private fwin: NavSpan = { x0: 0, y0: 0, w: 0, h: 0 };
  private fnw = 0;
  /** True when a walk from outside the span of the current field reaches it. */
  private fopen = false;

  /** Distance of array sub cell c in the current field, UNREACHED outside its span. */
  private fieldAt(c: number): number {
    const w = this.fwin;
    const sx = c % this.fnw;
    const x = sx - w.x0;
    const y = (c - sx) / this.fnw - w.y0;
    return x < 0 || y < 0 || x >= w.w || y >= w.h ? UNREACHED : this.fdist[y * w.w + x]!;
  }

  /** True when array sub cell c lies in the span of the current field. */
  private inField(c: number): boolean {
    const w = this.fwin;
    const sx = c % this.fnw;
    const x = sx - w.x0;
    const y = (c - sx) / this.fnw - w.y0;
    return x >= 0 && y >= 0 && x < w.w && y < w.h;
  }

  /**
   * Selects the flow field of goal sub cell `goal` on grid g as the current field, filled on first use and kept until the
   * walk graphs change. Its span is centred on the field key, so the field is a pure function of the key.
   */
  private field(g: number, n: NavGrid, grid: TerminalGrid, goal: number, walking: boolean): void {
    const set = this.fields[g]!;
    set.clock++;
    const key = fieldKey(n, goal, walking);
    let slot = -1;
    let oldest = 0;
    this.fnw = n.w;
    for (let i = 0; i < set.key.length; i++) {
      if (set.key[i] === key) {
        set.stamp[i] = set.clock;
        this.fdist = set.dist[i]!;
        this.fwin = set.win[i]!;
        this.fopen = set.open[i] === 1;
        return;
      }
      if (slot < 0 || set.stamp[i]! < oldest) {
        slot = i;
        oldest = set.stamp[i]!;
      }
    }
    const centre = fieldCentre(n, goal, walking);
    const cx = centre % n.w;
    const cy = (centre - cx) / n.w;
    const win = set.win[slot]!;
    win.x0 = Math.max(0, cx - MOTION.fieldRadiusSubs);
    win.y0 = Math.max(0, cy - MOTION.fieldRadiusSubs);
    win.w = Math.min(n.w - 1, cx + MOTION.fieldRadiusSubs) - win.x0 + 1;
    win.h = Math.min(n.h - 1, cy + MOTION.fieldRadiusSubs) - win.y0 + 1;
    const dist = set.dist[slot]!;
    this.fopen = fillNavField(n, grid, goal, dist, this.queue, walking, win);
    set.open[slot] = this.fopen ? 1 : 0;
    set.key[slot] = key;
    set.stamp[slot] = set.clock;
    this.fdist = dist;
    this.fwin = win;
  }

  /**
   * True when the walks out of sub cell a, heading for `via` as fillNavField's steps do, stay inside the span of the
   * current field and within MOTION.pocketSubs sub cells, none of them reached by the field: a pocket no walk leaves,
   * so the field over the whole grid would not reach a either.
   */
  private pocketClosed(n: NavGrid, grid: TerminalGrid, a: number, via: number): boolean {
    if (this.inField(a) === false) return false;
    const mark = ++this.seenClock;
    const list = this.pocket;
    this.seen[a] = mark;
    list[0] = a;
    let tail = 1;
    for (let head = 0; head < tail; head++) {
      const c = list[head]!;
      for (let d = 0; d < 4; d++) {
        const m = neighbour(n, c, d);
        if (m < 0 || this.seen[m] === mark || !navStep(n, grid, c, d, via)) continue;
        if (!this.inField(m) || this.fieldAt(m) !== UNREACHED || tail === list.length) return false;
        this.seen[m] = mark;
        list[tail++] = m;
      }
    }
    return true;
  }

  /** As field, over the whole grid, from the few slots kept for that, least recently used. */
  private wideField(g: number, n: NavGrid, grid: TerminalGrid, goal: number, walking: boolean): void {
    const set = this.fields[g]!;
    set.clock++;
    const key = fieldKey(n, goal, walking);
    this.fnw = n.w;
    this.fwin = set.wideWin;
    let slot = -1;
    let oldest = 0;
    for (let i = 0; i < set.wideKey.length; i++) {
      if (set.wideKey[i] === key) {
        set.wideStamp[i] = set.clock;
        this.fdist = set.wideDist[i]!;
        return;
      }
      if (slot < 0 || set.wideStamp[i]! < oldest) {
        slot = i;
        oldest = set.wideStamp[i]!;
      }
    }
    const dist = set.wideDist[slot]!;
    fillNavField(n, grid, goal, dist, this.queue, walking, set.wideWin);
    set.wideKey[slot] = key;
    set.wideStamp[slot] = set.clock;
    this.fdist = dist;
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

/** Array sub cell next to s in direction d (-x, +x, -y, +y), -1 off the grid. */
function neighbour(n: NavGrid, s: number, d: number): number {
  const sx = s % n.w;
  const sy = (s - sx) / n.w;
  const nx = sx + DX[d]!;
  const ny = sy + DY[d]!;
  return nx < 0 || ny < 0 || nx >= n.w || ny >= n.h ? -1 : ny * n.w + nx;
}

/** True when a walker may step out of sub cell s in direction d as far as the zone access of the cell edges and the door frames go. */
function crossOk(n: NavGrid, grid: TerminalGrid, s: number, d: number): boolean {
  if (((n.cut[s]! >> d) & 1) !== 0) return false;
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
  if ((n.pass[s]! & (1 << d)) !== 0) return true;
  const m = neighbour(n, s, d);
  return m >= 0 && crossOk(n, grid, s, d) && navEnter(n, m, goal);
}

/** True when the field of `goal` is seeded by its whole terminal cell: the goal is plain, or a walker's goal cell holds a plain sub cell. */
function seedsByCell(n: NavGrid, goal: number, walking: boolean): boolean {
  if (navPlain(n, goal)) return true;
  if (!walking) return false;
  const gx = goal % n.w;
  const gy = (goal - gx) / n.w;
  const x0 = Math.floor(gx / NAV_SUB) * NAV_SUB;
  const y0 = Math.floor(gy / NAV_SUB) * NAV_SUB;
  for (let j = 0; j < NAV_SUB; j++) {
    for (let i = 0; i < NAV_SUB; i++) if (navPlain(n, (y0 + j) * n.w + x0 + i)) return true;
  }
  return false;
}

/** Cache key of the flow field of goal sub cell `goal`: its terminal cell when it seeds by cell, else the sub cell itself. */
function fieldKey(n: NavGrid, goal: number, walking: boolean): number {
  return seedsByCell(n, goal, walking) ? navCellOf(n, goal) : (n.w / NAV_SUB) * (n.h / NAV_SUB) + goal;
}

/** Sub cell a flow field is centred on: the middle of the goal's terminal cell when the field seeds by cell, else the goal. */
function fieldCentre(n: NavGrid, goal: number, walking: boolean): number {
  if (!seedsByCell(n, goal, walking)) return goal;
  const gx = goal % n.w;
  const gy = (goal - gx) / n.w;
  const half = NAV_SUB >> 1;
  return (Math.floor(gy / NAV_SUB) * NAV_SUB + half) * n.w + Math.floor(gx / NAV_SUB) * NAV_SUB + half;
}

/** The part of a navigation grid a flow field covers: sub cells x0 to x0 + w - 1 and y0 to y0 + h - 1, stored row by row. */
export interface NavSpan {
  x0: number;
  y0: number;
  w: number;
  h: number;
}

/**
 * Fills dist with the sub cell steps from every sub cell of the span to the goal, UNREACHED where it cannot be reached
 * inside the span; dist holds win.w by win.h entries, the span being the whole grid when omitted. A plain goal,
 * or any goal of a walker whose terminal cell holds a plain sub cell, seeds every plain sub cell of that terminal cell;
 * any other goal seeds itself. The step into a seed checks only the
 * zone access, so walkers come up beside a goal they may not enter. Returns true when a walk from outside the span
 * reaches it, so a sub cell left UNREACHED may still join the goal round the outside.
 */
export function fillNavField(
  n: NavGrid,
  grid: TerminalGrid,
  goal: number,
  dist: Uint16Array,
  queue: Int32Array,
  walking = false,
  win: NavSpan = { x0: 0, y0: 0, w: n.w, h: n.h },
): boolean {
  dist.fill(UNREACHED, 0, win.w * win.h);
  const W = n.w;
  const wx0 = win.x0;
  const wy0 = win.y0;
  const ww = win.w;
  const wx1 = wx0 + ww;
  const wy1 = wy0 + win.h;
  let tail = 0;
  // A field seeded by a whole cell is cached by that cell, so it must not depend on which sub cell of it the goal is:
  // its steps enter no prop or lane sub cell, as for a plain goal, and its seeds are the plain sub cells.
  const byCell = seedsByCell(n, goal, walking);
  const via = byCell ? -1 : goal;
  if (byCell) {
    const gx = goal % W;
    const gy = (goal - gx) / W;
    const x0 = Math.floor(gx / NAV_SUB) * NAV_SUB;
    const y0 = Math.floor(gy / NAV_SUB) * NAV_SUB;
    for (let j = 0; j < NAV_SUB; j++) {
      for (let i = 0; i < NAV_SUB; i++) {
        const x = x0 + i;
        const y = y0 + j;
        if (x < wx0 || y < wy0 || x >= wx1 || y >= wy1) continue;
        const c = y * W + x;
        if (!navPlain(n, c)) continue;
        dist[(y - wy0) * ww + x - wx0] = 0;
        queue[tail++] = c;
      }
    }
  } else {
    const gx = goal % W;
    const gy = (goal - gx) / W;
    if (gx >= wx0 && gy >= wy0 && gx < wx1 && gy < wy1) {
      dist[(gy - wy0) * ww + gx - wx0] = 0;
      queue[tail++] = goal;
    }
  }
  const pass = n.pass;
  let open = false;
  let head = 0;
  while (head < tail) {
    const c = queue[head++]!;
    const cx = c % W;
    const cy = (c - cx) / W;
    const dc = dist[(cy - wy0) * ww + cx - wx0]!;
    if (dc >= UNREACHED - 1) continue;
    for (let d = 0; d < 4; d++) {
      const mx = cx + DX[d]!;
      const my = cy + DY[d]!;
      if (mx < 0 || my < 0 || mx >= W || my >= n.h) continue;
      const inside = mx >= wx0 && my >= wy0 && mx < wx1 && my < wy1;
      const di = (my - wy0) * ww + mx - wx0;
      if (inside && dist[di] !== UNREACHED) continue;
      const m = my * W + mx;
      // The walker steps from m to c, the other way along this edge.
      if (((pass[m]! >> (d ^ 1)) & 1) === 0 && (dc === 0 ? !crossOk(n, grid, m, d ^ 1) : !navStep(n, grid, m, d ^ 1, via))) continue;
      // A walker outside the span reaches the goal through it, so walks from inside may also run outside.
      if (!inside) {
        open = true;
        continue;
      }
      dist[di] = dc + 1;
      queue[tail++] = m;
    }
  }
  return open;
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

/**
 * True when a passenger can be given the spot (x1, y1) and walk to it from (x0, y0), both in logical grid meters: the
 * spot is on a plain sub cell and the straight line between the two sub cells is a run of steps `navStep` allows
 * toward the spot, at most `maxSubs` sub cells apart on either axis.
 */
export function navSeesPoints(n: NavGrid, grid: TerminalGrid, x0: number, y0: number, x1: number, y1: number, maxSubs: number): boolean {
  if (!navStandAt(n, x1, y1)) return false;
  const a = navIndex(n, x0, y0);
  const b = navIndex(n, x1, y1);
  return a >= 0 && (a === b || navSees(n, grid, a, b, b, maxSubs));
}
