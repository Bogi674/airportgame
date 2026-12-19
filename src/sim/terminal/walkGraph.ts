import { BUSINESS, PROFILES } from '@data/index';
import { FIXTURE_FOOTPRINT, FIXTURE_KEYS, TERMINAL_CELL_M, type TerminalGrid } from '@shared/business';
import { DOOR_WALL } from '@shared/openings';
import { fixtureCells } from '@shared/terminalOps';
import { labelRooms } from '@shared/terminalRooms';
import { blockPropEdges, effectiveZones, stepAud, walkBlockMask, zoneAccess, type ZoneAccess } from '@shared/terminalZones';
import { travelatorLanes, type TravelatorLane } from '@shared/travelator';
import { NAV, NAV_SUB, buildNavGrid, updateNavGrid, type NavGrid } from './navGrid';
import { newWalkCache, type WalkCache } from './walkDistance';

/** Kinds of walk node. A node is a cell that walking routes must know about. */
/** Ride is the floor cell at either end of a travelator belt (T77). */
export const WALK_NODE = { Lattice: 1, Door: 2, Fixture: 3, Gate: 4, Ride: 5 } as const;

/** Side of a block in logical cells. */
const L = BUSINESS.terminal.walk.latticeCells;
const SEATING = FIXTURE_KEYS.indexOf('seating') + 1;
/** A fixtureRot below this marks the anchor of a fixture, see TerminalGrid. */
const TAIL_ROT = 5;
/** Cells a fixture's cells reach from its anchor: the longest footprint side. */
const FIXTURE_CELLS = Math.max(...Object.values(FIXTURE_FOOTPRINT).flat(2));
/** Blocks a fixture's cells reach past its anchor's block, plus one. */
const FIXTURE_REACH = Math.ceil(FIXTURE_CELLS / L) + 1;
/** Local offset of the lattice centre inside its block, the logical cell 1 of each block. */
const CENTRE = 1;
const DX = [-1, 1, 0, 0];
const DY = [0, 0, -1, 1];
/**
 * Block offsets that sight edges may span, as flat (dx, dy) pairs: the block itself, its 8 neighbours and
 * the 8 knight moves.
 */
const SIGHT_OFFSETS = [
  0, 0, -1, -1, 0, -1, 1, -1, -1, 0, 1, 0, -1, 1, 0, 1, 1, 1,
  -1, -2, 1, -2, -1, 2, 1, 2, -2, -1, 2, -1, -2, 1, 2, 1,
];
/** Scratch for one block of at most L by L cells. Reused across blocks so no block allocates. */
const blockQueue = new Int32Array(L * L);
const blockDone = new Uint8Array(L * L);
/** Scratch for subPath over navigation sub cells, grown on demand. -1 marks an unvisited sub cell; reset after each search. */
let pathQueue = new Int32Array(0);
let pathFrom = new Int32Array(0);
/** Sub cells per cell side as a fraction: the side of a sub cell in cell units. */
const SUB = 1 / NAV_SUB;
/** Half the width of a walker in cell units: a route keeps it clear of everything a walker may not enter. */
const BODY = PROFILES.paxMotion.bodyRadiusM / TERMINAL_CELL_M;
/** Spacing of the body squares a route line is checked with, in cell units. Equal to BODY, so the squares overlap. */
const SAMPLE = BODY;
/** Shrinks a body square by this much, in cell units, so a square that only touches a sub cell edge does not count it. */
const TOUCH = 1e-6;

/** Inclusive range of blocks in logical block coordinates. */
export interface BlockRect {
  bx0: number;
  by0: number;
  bx1: number;
  by1: number;
}

export interface WalkGraph {
  /** Id of the grid this graph was built from. */
  grid: number;
  /** Logical cell of array cell (0, 0), copied from the grid. */
  x0: number;
  y0: number;
  /** Array size in cells, copied from the grid. */
  w: number;
  h: number;
  /** Per array cell: 0 for no node, otherwise a WALK_NODE kind. */
  cellKind: Uint8Array;
  /** Per array cell: array index of the lattice node of the cell's group, -1 without floor. */
  cellMain: Int32Array;
  /** Per array cell: compact node id, -1 when the cell is not a node. */
  cellNode: Int32Array;
  nodeCount: number;
  /** Per node: array index of its cell. Ascending. */
  nodeCell: Int32Array;
  /** Per node: logical cell x. */
  nodeX: Int16Array;
  /** Per node: logical cell y. */
  nodeY: Int16Array;
  /** Per node: a WALK_NODE kind. */
  nodeKind: Uint8Array;
  /** Per node: room id of its cell from labelRooms, -1 without floor. */
  nodeRoom: Int32Array;
  /** Per node: where a route passes it, in logical cell units: the cell centre, or the open sub cell nearest it (PX9). */
  nodePX: Float32Array;
  nodePY: Float32Array;
  /** Per node: 1 for a fixture whose cells hold no walkable sub cell (a desk). A route may start or end there, never pass. */
  nodeSink: Uint8Array;
  /** Per node: first index into edgeTo and edgeLen, with one extra entry at the end. */
  edgeStart: Int32Array;
  /** Per edge: target node id. */
  edgeTo: Int32Array;
  /** Per edge: walking length in metres. */
  edgeLen: Float32Array;
  /** Per edge: the audiences that may take it, AUD bits. The graph is directed, so an edge and its reverse can differ. */
  edgeMask: Uint8Array;
  /**
   * Per edge: first point of its bends in polyXY, with one extra entry at the end. A route along the edge runs from the
   * point of its node through these bends, in order, to the point of its target node (PX9).
   */
  edgePoly: Int32Array;
  /** Bend points of every edge as x, y pairs in logical cell units. */
  polyXY: Float32Array;
  /** The 0.5 m navigation grid the routes are checked on, rebuilt with the graph (PX9). */
  nav: NavGrid;
  /** 1 on floor cells without a sub cell a walker may pass through: fixture bodies, seats and queue lanes. Never in a group. */
  solid: Uint8Array;
  /** Per array cell: the anchor cell of the fixture covering it, -1 for none. */
  cellFixture: Int32Array;
  /** 1 on floor cells whose sub cells all let a route through, with no door frame: a body there needs no sub cell check. */
  open: Uint8Array;
  /** Per array cell: bit k set when its local sub cell k, in row order, lets a route through. */
  subs: Uint16Array;
  /** Per array cell: bit 0 set when the edge to the +x neighbour, bit 1 when the edge to the +y one, is not open to everyone both ways. */
  shut: Uint8Array;
  /**
   * Summed area tables, (w + 1) by (h + 1), so a box of cells is checked at once: cells that are not open, vertical
   * edges to the +x neighbour and horizontal edges to the +y neighbour that are not open to everyone both ways.
   */
  sumShut: Int32Array;
  sumV: Int32Array;
  sumH: Int32Array;
  /** Who may cross each cell edge of the grid, kept from the last rebuild. Never recomputed per tick. */
  access: ZoneAccess;
  /** 1 on floor cells that props block (T76) or a travelator covers (T77): no node and no walking there. From the last rebuild. */
  blocked: Uint8Array;
  /** Travelator belts from the last rebuild (T77), each a ride edge both ways between its two end cells. */
  lanes: TravelatorLane[];
  /** Per array cell, 1 on the end cell of a travelator belt, which is always a node. From the last rebuild. */
  rideEnd: Uint8Array;
  /** Effective zone per array cell from the last rebuild, 0 without floor. Read by the curb and the queue cells. */
  effective: Uint8Array;
  /** Cached walking distance rows for passengers over the edges above, see walkDistance. */
  cache: WalkCache;
  /** The same for staff, over the edges staff may take. */
  staffCache: WalkCache;
}

/** True when everyone may cross the edge from array cell (x, y) in direction d, both ways. */
function full(acc: ZoneAccess, g: TerminalGrid, x: number, y: number, d: number): boolean {
  if (stepAud(acc, g, x, y, d) !== 3) return false;
  return stepAud(acc, g, x + DX[d]!, y + DY[d]!, d ^ 1) === 3;
}

/** True when an edge lets some audience or direction through but not all of them. */
const restricted = (ab: number, ba: number): boolean => ab + ba > 0 && !(ab === 3 && ba === 3);

/** True when any edge of array cell (ax, ay) is restricted, so the cell is a gate node. */
function gateBeside(acc: ZoneAccess, g: TerminalGrid, ax: number, ay: number): boolean {
  for (let d = 0; d < 4; d++) {
    if (restricted(stepAud(acc, g, ax, ay, d), stepAud(acc, g, ax + DX[d]!, ay + DY[d]!, d ^ 1))) return true;
  }
  return false;
}

/** Collects the floor cells of the block that start at (ax0, ay0) and connect to the start in blockQueue, solid cells left out. */
function floodGroup(g: TerminalGrid, acc: ZoneAccess, solid: Uint8Array, ax0: number, ay0: number, start: number): number {
  let head = 0;
  let tail = 0;
  blockQueue[tail++] = start;
  blockDone[start] = 1;
  while (head < tail) {
    const q = blockQueue[head++]!;
    const qx = ax0 + (q % L);
    const qy = ay0 + Math.floor(q / L);
    for (let d = 0; d < 4; d++) {
      if (!full(acc, g, qx, qy, d)) continue;
      const lx = qx + DX[d]! - ax0;
      const ly = qy + DY[d]! - ay0;
      if (lx < 0 || ly < 0 || lx >= L || ly >= L) continue;
      const k = ly * L + lx;
      if (blockDone[k] === 1 || solid[(ay0 + ly) * g.w + ax0 + lx] === 1) continue;
      blockDone[k] = 1;
      blockQueue[tail++] = k;
    }
  }
  return tail;
}

/** True when the edge on any side of floor cell (ax, ay) is a door, including an outer door with bare ground beyond. */
function doorBeside(g: TerminalGrid, ax: number, ay: number): boolean {
  const W = g.w;
  return (
    DOOR_WALL[g.vWall[ay * (W + 1) + ax]!] === 1 ||
    DOOR_WALL[g.vWall[ay * (W + 1) + ax + 1]!] === 1 ||
    DOOR_WALL[g.hWall[ay * W + ax]!] === 1 ||
    DOOR_WALL[g.hWall[(ay + 1) * W + ax]!] === 1
  );
}

/** Marks the nodes of one block. Its cells are the array cells whose logical block is (bx, by). */
function fillBlock(g: TerminalGrid, wg: WalkGraph, bx: number, by: number): void {
  const W = g.w;
  const ax0 = bx * L - g.x0;
  const ay0 = by * L - g.y0;
  for (let ly = 0; ly < L; ly++) {
    const ay = ay0 + ly;
    if (ay < 0 || ay >= g.h) continue;
    for (let lx = 0; lx < L; lx++) {
      const ax = ax0 + lx;
      if (ax < 0 || ax >= W) continue;
      wg.cellKind[ay * W + ax] = 0;
      wg.cellMain[ay * W + ax] = -1;
    }
  }
  blockDone.fill(0);
  // Local index order is array index order inside a block, so each group starts at its first cell.
  for (let k = 0; k < L * L; k++) {
    const ax = ax0 + (k % L);
    const ay = ay0 + Math.floor(k / L);
    if (ax < 0 || ay < 0 || ax >= W || ay >= g.h) continue;
    if (g.floor[ay * W + ax]! <= 0 || wg.blocked[ay * W + ax] === 1 || wg.solid[ay * W + ax] === 1 || blockDone[k] === 1) continue;
    const tail = floodGroup(g, wg.access, wg.solid, ax0, ay0, k);
    const centreK = CENTRE * L + CENTRE;
    let main = (ay0 + Math.floor(k / L)) * W + ax0 + (k % L);
    for (let i = 0; i < tail; i++) {
      if (blockQueue[i] === centreK) {
        main = (ay0 + CENTRE) * W + ax0 + CENTRE;
        break;
      }
    }
    for (let i = 0; i < tail; i++) {
      const q = blockQueue[i]!;
      wg.cellMain[(ay0 + Math.floor(q / L)) * W + ax0 + (q % L)] = main;
    }
    wg.cellKind[main] = WALK_NODE.Lattice;
  }
  for (let k = 0; k < L * L; k++) {
    const ax = ax0 + (k % L);
    const ay = ay0 + Math.floor(k / L);
    if (ax < 0 || ay < 0 || ax >= W || ay >= g.h) continue;
    const c = ay * W + ax;
    if (g.floor[c]! <= 0 || wg.blocked[c] === 1) continue;
    const fixture = g.fixture[c]!;
    if (fixture > 0 && fixture !== SEATING && g.fixtureRot[c]! < TAIL_ROT) wg.cellKind[c] = WALK_NODE.Fixture;
    // A solid cell is a node only as the anchor of a fixture: a route may end at a desk but never cross one.
    else if (wg.solid[c] === 1) continue;
    // A door cell that is also its group's lattice node must still read as a door, or the terminal loses its curb.
    else if ((wg.cellKind[c] === 0 || wg.cellKind[c] === WALK_NODE.Lattice) && doorBeside(g, ax, ay)) wg.cellKind[c] = WALK_NODE.Door;
    else if (wg.cellKind[c] === 0 && wg.rideEnd[c] === 1) wg.cellKind[c] = WALK_NODE.Ride;
    else if (wg.cellKind[c] !== WALK_NODE.Door && gateBeside(wg.access, g, ax, ay)) wg.cellKind[c] = WALK_NODE.Gate;
  }
}

/**
 * Marks the walk nodes of every block in r. A block is an L by L square of logical cells. Floor cells that
 * connect inside their block form one group that shares a lattice node, placed on the block centre when
 * the group holds it. Fixture anchors and cells beside a door are nodes of their own.
 */
function fillNodes(g: TerminalGrid, wg: WalkGraph, r: BlockRect): void {
  for (let by = r.by0; by <= r.by1; by++) {
    for (let bx = r.bx0; bx <= r.bx1; bx++) fillBlock(g, wg, bx, by);
  }
}

/** Gives every node a compact id in index order and fills the per node arrays. */
function compactNodes(g: TerminalGrid, wg: WalkGraph): void {
  const n = g.w * g.h;
  const rooms = labelRooms(g);
  let count = 0;
  for (let c = 0; c < n; c++) if (wg.cellKind[c]! > 0) count++;
  wg.nodeCount = count;
  wg.nodeCell = new Int32Array(count);
  wg.nodeX = new Int16Array(count);
  wg.nodeY = new Int16Array(count);
  wg.nodeKind = new Uint8Array(count);
  wg.nodeRoom = new Int32Array(count);
  wg.nodePX = new Float32Array(count);
  wg.nodePY = new Float32Array(count);
  wg.nodeSink = new Uint8Array(count);
  let id = 0;
  for (let c = 0; c < n; c++) {
    if (wg.cellKind[c] === 0) {
      wg.cellNode[c] = -1;
      continue;
    }
    const ax = c % g.w;
    const ay = (c - ax) / g.w;
    wg.cellNode[c] = id;
    wg.nodeCell[id] = c;
    wg.nodeX[id] = ax + g.x0;
    wg.nodeY[id] = ay + g.y0;
    wg.nodeKind[id] = wg.cellKind[c]!;
    wg.nodeRoom[id] = rooms[c]!;
    nodePoint(wg, c, id);
    wg.nodeSink[id] = wg.solid[c]!;
    id++;
  }
}

/** True when sub cell s lets a route through: open floor, a fixture walk mask included, outside every queue lane. */
function transit(n: NavGrid, s: number): boolean {
  return n.kind[s] === NAV.Open && n.lane[s]! < 0;
}

/** Sets wg.solid, wg.open and wg.subs of array cell c from the navigation grid of wg. Returns true when any changed. */
function markCell(g: TerminalGrid, wg: WalkGraph, c: number): boolean {
  const n = wg.nav;
  const before = wg.subs[c]! | (wg.open[c]! << 16) | (wg.solid[c]! << 17);
  wg.solid[c] = 0;
  wg.open[c] = 0;
  wg.subs[c] = 0;
  if (g.floor[c]! > 0) {
    const cx = c % g.w;
    const cy = (c - cx) / g.w;
    let bits = 0;
    let frames = 0;
    for (let k = 0; k < NAV_SUB * NAV_SUB; k++) {
      const s = (cy * NAV_SUB + Math.floor(k / NAV_SUB)) * n.w + cx * NAV_SUB + (k % NAV_SUB);
      if (transit(n, s)) bits |= 1 << k;
      frames |= n.cut[s]!;
    }
    wg.subs[c] = bits;
    wg.solid[c] = bits === 0 ? 1 : 0;
    wg.open[c] = bits === ALL_SUBS && frames === 0 ? 1 : 0;
  }
  return (wg.subs[c]! | (wg.open[c]! << 16) | (wg.solid[c]! << 17)) !== before;
}

/** All sub cells of a cell as bits, in local row order. */
const ALL_SUBS = (1 << (NAV_SUB * NAV_SUB)) - 1;
/** The four sub cells around a cell's centre as bits. */
const CENTRE_SUBS = (() => {
  const m = NAV_SUB / 2;
  return (1 << ((m - 1) * NAV_SUB + m - 1)) | (1 << ((m - 1) * NAV_SUB + m)) | (1 << (m * NAV_SUB + m - 1)) | (1 << (m * NAV_SUB + m));
})();

/** Array cell range of the cells markSolid found changed, empty when x0 > x1. */
const changed = { x0: 0, y0: 0, x1: -1, y1: -1 };

/**
 * Fills wg.cellFixture and the summed area tables, and wg.solid, wg.open and wg.subs for the array cells from (cx0, cy0)
 * to (cx1, cy1), inclusive, the whole grid by default, from the grid and the navigation grid of wg. Leaves the range of
 * the cells whose values changed in `changed`.
 */
function markSolid(g: TerminalGrid, wg: WalkGraph, cx0 = 0, cy0 = 0, cx1 = g.w - 1, cy1 = g.h - 1): void {
  changed.x0 = g.w;
  changed.y0 = g.h;
  changed.x1 = -1;
  changed.y1 = -1;
  wg.cellFixture.fill(-1);
  for (let a = 0; a < g.fixture.length; a++) {
    if (g.fixture[a] === 0 || g.fixtureRot[a]! >= TAIL_ROT) continue;
    for (const c of fixtureCells(g, a)) wg.cellFixture[c] = a;
  }
  for (let cy = Math.max(0, cy0); cy <= Math.min(g.h - 1, cy1); cy++) {
    for (let cx = Math.max(0, cx0); cx <= Math.min(g.w - 1, cx1); cx++) {
      if (!markCell(g, wg, cy * g.w + cx)) continue;
      changed.x0 = Math.min(changed.x0, cx);
      changed.y0 = Math.min(changed.y0, cy);
      changed.x1 = Math.max(changed.x1, cx);
      changed.y1 = Math.max(changed.y1, cy);
    }
  }
  // Edges to the +x and +y neighbours, for the cells of the region and the ones just before it, whose edges border it.
  for (let cy = Math.max(0, cy0 - 1); cy <= Math.min(g.h - 1, cy1); cy++) {
    for (let cx = Math.max(0, cx0 - 1); cx <= Math.min(g.w - 1, cx1); cx++) {
      const v = cx + 1 < g.w && full(wg.access, g, cx, cy, 1) ? 0 : 1;
      const h = cy + 1 < g.h && full(wg.access, g, cx, cy, 3) ? 0 : 2;
      wg.shut[cy * g.w + cx] = v | h;
    }
  }
  // Summed area tables over the cells: entry (x + 1, y + 1) sums the cells and edges from (0, 0) to (x, y). Rows
  // above the region and the row before it keep their sums.
  const S = g.w + 1;
  for (let y = Math.max(0, cy0 - 1); y < g.h; y++) {
    for (let x = 0; x < g.w; x++) {
      const c = y * g.w + x;
      const at = (y + 1) * S + x + 1;
      const shut = wg.open[c] === 1 ? 0 : 1;
      const v = wg.shut[c]! & 1;
      const h = wg.shut[c]! >> 1;
      wg.sumShut[at] = shut + wg.sumShut[at - 1]! + wg.sumShut[at - S]! - wg.sumShut[at - S - 1]!;
      wg.sumV[at] = v + wg.sumV[at - 1]! + wg.sumV[at - S]! - wg.sumV[at - S - 1]!;
      wg.sumH[at] = h + wg.sumH[at - 1]! + wg.sumH[at - S]! - wg.sumH[at - S - 1]!;
    }
  }
}

/**
 * Sets the route point of node id at array cell c: the cell centre when the four sub cells around it let a route
 * through or the cell is solid, else the centre of the passable sub cell nearest the cell centre, first in index order.
 */
function nodePoint(wg: WalkGraph, c: number, id: number): void {
  const cx = c % wg.w;
  const cy = (c - cx) / wg.w;
  const bits = wg.subs[c]!;
  let px = cx + 0.5;
  let py = cy + 0.5;
  if (wg.solid[c] === 0 && (bits & CENTRE_SUBS) !== CENTRE_SUBS) {
    const mid = NAV_SUB / 2;
    let best = Infinity;
    for (let k = 0; k < NAV_SUB * NAV_SUB; k++) {
      if (((bits >> k) & 1) === 0) continue;
      const i = k % NAV_SUB;
      const j = (k - i) / NAV_SUB;
      const d = (i + 0.5 - mid) ** 2 + (j + 0.5 - mid) ** 2;
      if (d >= best) continue;
      best = d;
      px = cx + (i + 0.5) * SUB;
      py = cy + (j + 0.5) * SUB;
    }
  }
  wg.nodePX[id] = px + wg.x0;
  wg.nodePY[id] = py + wg.y0;
}

/** The ends a route line or search is checked for: fixture anchors whose solid cells it may cross, and one edge it may pass. */
interface RouteEnds {
  /** Anchor cells of the fixtures at either end whose solid cells count as passable, -1 for none. */
  endA: number;
  endB: number;
  /** Two neighbouring cells whose shared edge counts as open to everyone, for a one way or audience edge; -1 for none. */
  passA: number;
  passB: number;
}

const ends: RouteEnds = { endA: -1, endB: -1, passA: -1, passB: -1 };

/** Sets the shared route ends: the solid fixture of each end node cell, and the edge to pass. */
function setEnds(wg: WalkGraph, a: number, b: number, passA: number, passB: number): RouteEnds {
  ends.endA = wg.solid[a] === 1 ? wg.cellFixture[a]! : -1;
  ends.endB = wg.solid[b] === 1 ? wg.cellFixture[b]! : -1;
  ends.passA = passA;
  ends.passB = passB;
  return ends;
}

/** True when array cell c is a solid cell of the fixture at one end of a route. */
function exempt(wg: WalkGraph, c: number, e: RouteEnds): boolean {
  if (wg.solid[c] !== 1) return false;
  const f = wg.cellFixture[c]!;
  return f >= 0 && (f === e.endA || f === e.endB);
}

/** True when a route may cross the edge of array cell (x, y) in direction d: open to everyone both ways, or the edge to pass. */
function edgeOk(g: TerminalGrid, wg: WalkGraph, x: number, y: number, d: number, e: RouteEnds): boolean {
  if (full(wg.access, g, x, y, d)) return true;
  if (e.passA < 0) return false;
  const c = y * g.w + x;
  const nc = (y + DY[d]!) * g.w + x + DX[d]!;
  return (c === e.passA && nc === e.passB) || (c === e.passB && nc === e.passA);
}

/**
 * True when a walker's body, a square of half side BODY centred on (px, py) in array cell units, lies on sub cells a
 * route may pass and straddles no cell edge it may not cross and no door frame.
 */
function squareClear(g: TerminalGrid, wg: WalkGraph, px: number, py: number, e: RouteEnds): boolean {
  // Fast path: a square on open cells only needs the cell edges it straddles to be open.
  const cx0 = Math.floor(px - BODY + TOUCH);
  const cx1 = Math.floor(px + BODY - TOUCH);
  const cy0 = Math.floor(py - BODY + TOUCH);
  const cy1 = Math.floor(py + BODY - TOUCH);
  if (boxOpen(g, wg, cx0, cy0, cx1, cy1)) return true;
  const n = wg.nav;
  const sx0 = Math.floor((px - BODY + TOUCH) * NAV_SUB);
  const sx1 = Math.floor((px + BODY - TOUCH) * NAV_SUB);
  const sy0 = Math.floor((py - BODY + TOUCH) * NAV_SUB);
  const sy1 = Math.floor((py + BODY - TOUCH) * NAV_SUB);
  if (sx0 < 0 || sy0 < 0 || sx1 >= n.w || sy1 >= n.h) return false;
  for (let sy = sy0; sy <= sy1; sy++) {
    for (let sx = sx0; sx <= sx1; sx++) {
      const s = sy * n.w + sx;
      const cx = Math.floor(sx / NAV_SUB);
      const cy = Math.floor(sy / NAV_SUB);
      const free = exempt(wg, cy * wg.w + cx, e);
      if (!free && !transit(n, s)) return false;
      if (sx < sx1 && (sx + 1) % NAV_SUB === 0) {
        const both = free && exempt(wg, cy * wg.w + cx + 1, e);
        if (!both && (((n.cut[s]! >> 1) & 1) !== 0 || !edgeOk(g, wg, cx, cy, 1, e))) return false;
      }
      if (sy < sy1 && (sy + 1) % NAV_SUB === 0) {
        const both = free && exempt(wg, (cy + 1) * wg.w + cx, e);
        if (!both && (((n.cut[s]! >> 3) & 1) !== 0 || !edgeOk(g, wg, cx, cy, 3, e))) return false;
      }
    }
  }
  return true;
}

/** Sum of a summed area table over the cells from (x0, y0) to (x1, y1), inclusive; 0 for an empty range. */
function boxSum(t: Int32Array, S: number, x0: number, y0: number, x1: number, y1: number): number {
  if (x1 < x0 || y1 < y0) return 0;
  return t[(y1 + 1) * S + x1 + 1]! - t[y0 * S + x1 + 1]! - t[(y1 + 1) * S + x0]! + t[y0 * S + x0]!;
}

/** True when every cell from (x0, y0) to (x1, y1) is open and every edge between two of them is open to everyone. */
function boxOpen(g: TerminalGrid, wg: WalkGraph, x0: number, y0: number, x1: number, y1: number): boolean {
  if (x0 < 0 || y0 < 0 || x1 >= g.w || y1 >= g.h) return false;
  const S = g.w + 1;
  return boxSum(wg.sumShut, S, x0, y0, x1, y1) === 0 && boxSum(wg.sumV, S, x0, y0, x1 - 1, y1) === 0 && boxSum(wg.sumH, S, x0, y0, x1, y1 - 1) === 0;
}

/** True when a route may step from array cell a to array cell b, a neighbour on a side or across a corner. */
function cellStep(g: TerminalGrid, wg: WalkGraph, a: number, b: number, e: RouteEnds): boolean {
  const ax = a % g.w;
  const ay = (a - ax) / g.w;
  const ex = (b % g.w) - ax;
  const ey = Math.floor(b / g.w) - ay;
  const dX = ex < 0 ? 0 : 1;
  const dY = ey < 0 ? 2 : 3;
  if (Math.abs(ex) + Math.abs(ey) === 1) return edgeOk(g, wg, ax, ay, ex !== 0 ? dX : dY, e);
  if (Math.abs(ex) !== 1 || Math.abs(ey) !== 1) return false;
  // Across a corner, both ways around it must be open.
  return edgeOk(g, wg, ax, ay, dX, e) && edgeOk(g, wg, ax + ex, ay, dY, e) && edgeOk(g, wg, ax, ay, dY, e) && edgeOk(g, wg, ax, ay + ey, dX, e);
}

/**
 * True when a walker can go straight from (x0, y0) to (x1, y1), in logical cell units, with its body clear the whole
 * way: body squares every SAMPLE along the line lie on passable sub cells, and every cell edge the centre crosses is open.
 */
function clearLine(g: TerminalGrid, wg: WalkGraph, x0: number, y0: number, x1: number, y1: number, e: RouteEnds): boolean {
  // Fast path: the whole box around the line, body included, is open floor with open edges.
  const bx0 = Math.floor(Math.min(x0, x1) - BODY + TOUCH) - wg.x0;
  const by0 = Math.floor(Math.min(y0, y1) - BODY + TOUCH) - wg.y0;
  const bx1 = Math.floor(Math.max(x0, x1) + BODY - TOUCH) - wg.x0;
  const by1 = Math.floor(Math.max(y0, y1) + BODY - TOUCH) - wg.y0;
  if (boxOpen(g, wg, bx0, by0, bx1, by1)) return true;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) / SAMPLE));
  let last = -1;
  for (let k = 0; k <= steps; k++) {
    const px = x0 + (dx * k) / steps - wg.x0;
    const py = y0 + (dy * k) / steps - wg.y0;
    const cx = Math.floor(px);
    const cy = Math.floor(py);
    if (cx < 0 || cy < 0 || cx >= g.w || cy >= g.h) return false;
    const c = cy * g.w + cx;
    if (last >= 0 && c !== last && !cellStep(g, wg, last, c, e)) return false;
    last = c;
    if (!squareClear(g, wg, px, py, e)) return false;
  }
  return true;
}

/** True when the route points of the nodes at array cells a and b see each other. */
function nodesSee(g: TerminalGrid, wg: WalkGraph, a: number, b: number): boolean {
  const ia = wg.cellNode[a]!;
  const ib = wg.cellNode[b]!;
  return clearLine(g, wg, wg.nodePX[ia]!, wg.nodePY[ia]!, wg.nodePX[ib]!, wg.nodePY[ib]!, setEnds(wg, a, b, -1, -1));
}

/**
 * True when a walker can go straight between the route points of array cells a and b, both nodes, or the centres of
 * cells that are not nodes. Exported for tests.
 */
export function walkSees(g: TerminalGrid, wg: WalkGraph, a: number, b: number): boolean {
  const ia = wg.cellNode[a]!;
  const ib = wg.cellNode[b]!;
  const ax = ia >= 0 ? wg.nodePX[ia]! : (a % g.w) + g.x0 + 0.5;
  const ay = ia >= 0 ? wg.nodePY[ia]! : Math.floor(a / g.w) + g.y0 + 0.5;
  const bx = ib >= 0 ? wg.nodePX[ib]! : (b % g.w) + g.x0 + 0.5;
  const by = ib >= 0 ? wg.nodePY[ib]! : Math.floor(b / g.w) + g.y0 + 0.5;
  return clearLine(g, wg, ax, ay, bx, by, setEnds(wg, a, b, -1, -1));
}

/** Bend points of the last subPath, as x, y pairs in logical cell units, from its start toward its end. */
const bends: number[] = [];

/**
 * Shortest walk on the navigation grid from the route point of the node at array cell a to the one at b, over the sub
 * cells of the cells in lattice groups m1 and m2, the solid cells of a fixture at either end and the cells of the edge
 * to pass. The walk is pulled straight wherever the body stays clear, and its bends are left in `bends`. Returns its
 * length in metres, Infinity when there is none. Allocates only when the grid grew.
 */
function subPath(g: TerminalGrid, wg: WalkGraph, a: number, b: number, m1: number, m2: number, passA: number, passB: number): number {
  bends.length = 0;
  const n = wg.nav;
  const size = n.w * n.h;
  if (pathFrom.length < size) {
    pathQueue = new Int32Array(size);
    pathFrom = new Int32Array(size).fill(-1);
  }
  const e = setEnds(wg, a, b, passA, passB);
  const ia = wg.cellNode[a]!;
  const ib = wg.cellNode[b]!;
  const x0 = wg.nodePX[ia]!;
  const y0 = wg.nodePY[ia]!;
  const x1 = wg.nodePX[ib]!;
  const y1 = wg.nodePY[ib]!;
  const subOf = (x: number, y: number): number => Math.floor((y - wg.y0) * NAV_SUB) * n.w + Math.floor((x - wg.x0) * NAV_SUB);
  const start = subOf(x0, y0);
  const goal = subOf(x1, y1);
  const allowed = (c: number): boolean => {
    const m = wg.cellMain[c]!;
    return (m >= 0 && (m === m1 || m === m2)) || c === passA || c === passB || exempt(wg, c, e);
  };
  let head = 0;
  let tail = 0;
  pathQueue[tail++] = start;
  pathFrom[start] = start;
  let found = start === goal;
  while (head < tail && !found) {
    const s = pathQueue[head++]!;
    const sx = s % n.w;
    const sy = (s - sx) / n.w;
    const cs = Math.floor(sy / NAV_SUB) * g.w + Math.floor(sx / NAV_SUB);
    for (let d = 0; d < 4; d++) {
      const mx = sx + DX[d]!;
      const my = sy + DY[d]!;
      if (mx < 0 || my < 0 || mx >= n.w || my >= n.h) continue;
      const m = my * n.w + mx;
      if (pathFrom[m] !== -1) continue;
      const cm = Math.floor(my / NAV_SUB) * g.w + Math.floor(mx / NAV_SUB);
      if (!allowed(cm)) continue;
      const free = exempt(wg, cm, e);
      if (!free && !transit(n, m)) continue;
      if (cm !== cs && !(free && exempt(wg, cs, e)) && (((n.cut[s]! >> d) & 1) !== 0 || !edgeOk(g, wg, cs % g.w, Math.floor(cs / g.w), d, e))) continue;
      pathFrom[m] = s;
      pathQueue[tail++] = m;
      if (m === goal) {
        found = true;
        break;
      }
    }
  }
  let length = Infinity;
  if (found) {
    // The walk as points: the start point, the centres of the sub cells between, the end point.
    const pts: number[] = [x1, y1];
    for (let s = pathFrom[goal]!; s !== start && goal !== start; s = pathFrom[s]!) {
      const sx = s % n.w;
      pts.push(wg.x0 + (sx + 0.5) * SUB, wg.y0 + ((s - sx) / n.w + 0.5) * SUB);
    }
    pts.push(x0, y0);
    // pts runs from the end back to the start; pull it straight from the start.
    const last = pts.length / 2 - 1;
    let i = last;
    length = 0;
    while (i > 0) {
      let j = i - 1;
      while (j > 0 && clearLine(g, wg, pts[2 * i]!, pts[2 * i + 1]!, pts[2 * (j - 1)]!, pts[2 * (j - 1) + 1]!, e)) j--;
      length += Math.hypot(pts[2 * j]! - pts[2 * i]!, pts[2 * j + 1]! - pts[2 * i + 1]!) * TERMINAL_CELL_M;
      if (j > 0) bends.push(pts[2 * j]!, pts[2 * j + 1]!);
      i = j;
    }
  }
  for (let k = 0; k < tail; k++) pathFrom[pathQueue[k]!] = -1;
  return length;
}

/** Array index of local cell k of block (bx, by), or -1 when that cell lies outside the grid. */
function blockCell(g: TerminalGrid, bx: number, by: number, k: number): number {
  const ax = bx * L - g.x0 + (k % L);
  const ay = by * L - g.y0 + Math.floor(k / L);
  return ax < 0 || ay < 0 || ax >= g.w || ay >= g.h ? -1 : ay * g.w + ax;
}

const blockXOf = (g: TerminalGrid, c: number): number => Math.floor(((c % g.w) + g.x0) / L);
const blockYOf = (g: TerminalGrid, c: number): number => Math.floor((Math.floor(c / g.w) + g.y0) / L);
const inRect = (bx: number, by: number, r: BlockRect): boolean => bx >= r.bx0 && bx <= r.bx1 && by >= r.by0 && by <= r.by1;

/** Block range that covers every cell of the grid. */
function gridRect(g: TerminalGrid): BlockRect {
  return {
    bx0: Math.floor(g.x0 / L),
    by0: Math.floor(g.y0 / L),
    bx1: Math.floor((g.x0 + g.w - 1) / L),
    by1: Math.floor((g.y0 + g.h - 1) / L),
  };
}

/** True when array cell c of the graph lies in a block of r. */
function cellInRect(wg: WalkGraph, c: number, r: BlockRect): boolean {
  const ax = c % wg.w;
  const ay = (c - ax) / wg.w;
  return inRect(Math.floor((ax + wg.x0) / L), Math.floor((ay + wg.y0) / L), r);
}

/** Edges on their way into the graph: tuples (cellA, cellB, lengthM, audiences A to B, audiences B to A, bends) with cellA below cellB. */
interface EdgeList {
  /** The tuples, TUPLE values each, in a buffer kept between builds; n values are in use. */
  t: Float64Array;
  n: number;
  /** Bend points per tuple that has any, from cellA toward cellB, as x, y pairs in logical cell units. */
  bends: Float32Array[];
}

/** Values per tuple of an EdgeList. */
const TUPLE = 6;

let tupleBuffer = new Float64Array(TUPLE * 4096);

/** An empty edge list over the shared tuple buffer. */
function newEdgeList(): EdgeList {
  return { t: tupleBuffer, n: 0, bends: [] };
}

/** Appends one tuple to out, growing the shared buffer when it is full. */
function pushTuple(out: EdgeList, a: number, b: number, len: number, ab: number, ba: number, ref: number): void {
  if (out.n + TUPLE > out.t.length) {
    const grown = new Float64Array(out.t.length * 2);
    grown.set(out.t);
    out.t = grown;
    tupleBuffer = grown;
  }
  const t = out.t;
  const k = out.n;
  t[k] = a;
  t[k + 1] = b;
  t[k + 2] = len;
  t[k + 3] = ab;
  t[k + 4] = ba;
  t[k + 5] = ref;
  out.n = k + TUPLE;
}

/** Pushes the edge between array cells a and b, with the bends from a toward b, ordered so its first cell is the lower. */
function pushEdge(out: EdgeList, a: number, b: number, len: number, ab: number, ba: number, pts: readonly number[] | Float32Array): void {
  let ref = -1;
  if (pts.length > 0) {
    const copy = new Float32Array(pts.length);
    for (let k = 0; k < pts.length; k += 2) {
      // Stored from the lower cell toward the higher one.
      const src = a < b ? k : pts.length - 2 - k;
      copy[k] = pts[src]!;
      copy[k + 1] = pts[src + 1]!;
    }
    ref = out.bends.length;
    out.bends.push(copy);
  }
  if (a < b) pushTuple(out, a, b, len, ab, ba, ref);
  else pushTuple(out, b, a, len, ba, ab, ref);
}

/**
 * Pushes the edges of the old graph whose two cells both lie outside the blocks of r, with their bends.
 * Must run before the nodes are refilled, because it reads the old node cells.
 */
function keptEdges(wg: WalkGraph, r: BlockRect, out: EdgeList): void {
  const n = wg.nodeCount;
  const inside = new Uint8Array(n);
  // Per node b: the next of its edges toward a higher node. Nodes are visited in id order, so the edges a to b with
  // b below a arrive in the order of b's own edges toward higher nodes, sorted by target: each one's reverse is there.
  const cur = new Int32Array(n);
  for (let b = 0; b < n; b++) {
    if (cellInRect(wg, wg.nodeCell[b]!, r)) inside[b] = 1;
    let e = wg.edgeStart[b]!;
    while (e < wg.edgeStart[b + 1]! && wg.edgeTo[e]! < b) e++;
    cur[b] = e;
  }
  for (let a = 0; a < n; a++) {
    for (let e = wg.edgeStart[a]!; e < wg.edgeStart[a + 1]!; e++) {
      const b = wg.edgeTo[e]!;
      if (b >= a) break;
      const f = cur[b]!++;
      if (inside[a] === 1 || inside[b] === 1) continue;
      const b0 = wg.edgePoly[f]!;
      const b1 = wg.edgePoly[f + 1]!;
      // Node ids follow cell order, so b's cell is below a's and the bends of f already run from it toward a's: no copy.
      let ref = -1;
      if (b1 > b0) {
        ref = out.bends.length;
        out.bends.push(wg.polyXY.subarray(2 * b0, 2 * b1));
      }
      pushTuple(out, wg.nodeCell[b]!, wg.nodeCell[a]!, wg.edgeLen[f]!, wg.edgeMask[f]!, wg.edgeMask[e]!, ref);
    }
  }
}

/** Pushes the walk on the navigation grid between the nodes at array cells a and b when there is one, see subPath. */
function pushWalk(g: TerminalGrid, wg: WalkGraph, out: EdgeList, a: number, b: number, m1: number, m2: number): void {
  const len = subPath(g, wg, a, b, m1, m2, -1, -1);
  if (Number.isFinite(len)) pushEdge(out, a, b, len, 3, 3, bends);
}

/**
 * Pushes the edges that touch the blocks of r, each pair once. Open edges carry everyone both ways. Sight edges join
 * nodes in nearby blocks whose route points see each other with a walker's body clear of every obstacle on the
 * navigation grid; the fallbacks join a node to its lattice node and neighbouring lattice groups to each other over
 * the shortest walk on that grid, so no edge crosses a desk, a seat, a queue lane or a fixture's machinery (PX9).
 */
function collectEdges(g: TerminalGrid, wg: WalkGraph, r: BlockRect, out: EdgeList): void {
  const W = g.w;
  const n = W * g.h;
  const seen = new Set<number>();
  const fresh = (a: number, b: number): boolean => {
    const key = Math.min(a, b) * n + Math.max(a, b);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  // Sight edges: a node sees nodes in the same block and in the blocks at the sight offsets.
  for (let by = r.by0 - 2; by <= r.by1 + 2; by++) {
    for (let bx = r.bx0 - 2; bx <= r.bx1 + 2; bx++) {
      for (let k = 0; k < L * L; k++) {
        const a = blockCell(g, bx, by, k);
        if (a < 0 || wg.cellKind[a] === 0) continue;
        for (let o = 0; o < SIGHT_OFFSETS.length; o += 2) {
          const tx = bx + SIGHT_OFFSETS[o]!;
          const ty = by + SIGHT_OFFSETS[o + 1]!;
          if (!inRect(bx, by, r) && !inRect(tx, ty, r)) continue;
          for (let k2 = 0; k2 < L * L; k2++) {
            const b = blockCell(g, tx, ty, k2);
            if (b <= a || wg.cellKind[b] === 0) continue;
            if (seen.has(a * n + b) || !nodesSee(g, wg, a, b)) continue;
            seen.add(a * n + b);
            const ia = wg.cellNode[a]!;
            const ib = wg.cellNode[b]!;
            const len = TERMINAL_CELL_M * Math.hypot(wg.nodePX[ib]! - wg.nodePX[ia]!, wg.nodePY[ib]! - wg.nodePY[ia]!);
            pushTuple(out, a, b, len, 3, 3, -1);
          }
        }
      }
    }
  }
  // Extra node fallback: a node that is not its group's lattice node walks to that lattice node. A solid fixture,
  // which belongs to no group, walks to the lattice node of every group beside its cells; those can lie a footprint
  // away, so solid fixtures are looked for that far around r.
  for (let by = r.by0 - FIXTURE_REACH; by <= r.by1 + FIXTURE_REACH; by++) {
    for (let bx = r.bx0 - FIXTURE_REACH; bx <= r.bx1 + FIXTURE_REACH; bx++) {
      const inside = inRect(bx, by, r);
      for (let k = 0; k < L * L; k++) {
        const x = blockCell(g, bx, by, k);
        if (x < 0 || wg.cellKind[x] === 0) continue;
        const m = wg.cellMain[x]!;
        if (m >= 0) {
          if (inside && m !== x && fresh(x, m)) pushWalk(g, wg, out, x, m, m, m);
          continue;
        }
        if (wg.solid[x] !== 1) continue;
        for (const f of fixtureCells(g, x)) {
          const fx = f % W;
          const fy = (f - fx) / W;
          for (let d = 0; d < 4; d++) {
            const nx = fx + DX[d]!;
            const ny = fy + DY[d]!;
            if (nx < 0 || ny < 0 || nx >= W || ny >= g.h) continue;
            const nm = wg.cellMain[ny * W + nx]!;
            if (nm < 0 || (!inside && !inRect(blockXOf(g, nm), blockYOf(g, nm), r))) continue;
            if (fresh(x, nm)) pushWalk(g, wg, out, x, nm, nm, nm);
          }
        }
      }
    }
  }
  // Group fallback: two lattice groups that touch across an open edge are joined.
  for (let by = r.by0 - 1; by <= r.by1 + 1; by++) {
    for (let bx = r.bx0 - 1; bx <= r.bx1 + 1; bx++) {
      for (let k = 0; k < L * L; k++) {
        const c = blockCell(g, bx, by, k);
        if (c < 0 || g.floor[c]! <= 0) continue;
        const x = c % W;
        const y = (c - x) / W;
        for (let d = 1; d < 4; d += 2) {
          if (!full(wg.access, g, x, y, d)) continue;
          const nc = d === 1 ? c + 1 : c + W;
          const m1 = wg.cellMain[c]!;
          const m2 = wg.cellMain[nc]!;
          if (m1 < 0 || m2 < 0 || m1 === m2) continue;
          if (!inRect(blockXOf(g, m1), blockYOf(g, m1), r) && !inRect(blockXOf(g, m2), blockYOf(g, m2), r)) continue;
          if (fresh(m1, m2)) pushWalk(g, wg, out, m1, m2, m1, m2);
        }
      }
    }
  }
  // Ride edges: a travelator belt joins its two end cells both ways, with the shorter length of the faster walk (T77).
  for (const l of wg.lanes) {
    if (wg.cellNode[l.a]! < 0 || wg.cellNode[l.b]! < 0) continue;
    if (!cellInRect(wg, l.a, r) && !cellInRect(wg, l.b, r)) continue;
    pushEdge(out, l.a, l.b, l.lenM, 3, 3, []);
  }
  // Restricted edges: a staff door or a transition joins its two gate cells one way or for some audiences only, over
  // the walk between their route points when the navigation grid has one, else straight across the shared edge.
  for (let by = r.by0 - 1; by <= r.by1 + 1; by++) {
    for (let bx = r.bx0 - 1; bx <= r.bx1 + 1; bx++) {
      for (let k = 0; k < L * L; k++) {
        const c = blockCell(g, bx, by, k);
        if (c < 0 || g.floor[c]! <= 0) continue;
        const x = c % W;
        const y = (c - x) / W;
        for (let d = 1; d < 4; d += 2) {
          const nc = d === 1 ? c + 1 : c + W;
          if (d === 1 ? x >= W - 1 : y >= g.h - 1) continue;
          if (!inRect(bx, by, r) && !inRect(blockXOf(g, nc), blockYOf(g, nc), r)) continue;
          const ab = stepAud(wg.access, g, x, y, d);
          const ba = stepAud(wg.access, g, x + DX[d]!, y + DY[d]!, d ^ 1);
          if (!restricted(ab, ba) || wg.cellNode[c]! < 0 || wg.cellNode[nc]! < 0) continue;
          const len = subPath(g, wg, c, nc, -1, -1, c, nc);
          if (Number.isFinite(len)) pushEdge(out, c, nc, len, ab, ba, bends);
          else pushEdge(out, c, nc, TERMINAL_CELL_M, ab, ba, []);
        }
      }
    }
  }
}

/** Writes the tuples as directed edges between node ids, sorted by from then to, each with its bends toward its target. */
function packEdges(wg: WalkGraph, list: EdgeList): void {
  const tuples = list.t;
  const pairs = list.n / TUPLE;
  const m = pairs * 2;
  const n = wg.nodeCount;
  wg.edgeStart = new Int32Array(n + 1);
  wg.edgeTo = new Int32Array(m);
  wg.edgeLen = new Float32Array(m);
  wg.edgeMask = new Uint8Array(m);
  // Per directed edge while sorting: the bends of its tuple or -1, and 1 when it runs from the tuple's higher cell to its lower one.
  const ref = new Int32Array(m);
  const rev = new Uint8Array(m);
  // Counting sort by from node: count each node's degree, prefix sum, then place each edge at its node's cursor.
  const start = wg.edgeStart;
  for (let p = 0; p < pairs; p++) {
    start[wg.cellNode[tuples[TUPLE * p]!]! + 1]! += 1;
    start[wg.cellNode[tuples[TUPLE * p + 1]!]! + 1]! += 1;
  }
  for (let i = 1; i <= n; i++) start[i]! += start[i - 1]!;
  const cursor = start.slice(0, n);
  for (let p = 0; p < pairs; p++) {
    const a = wg.cellNode[tuples[TUPLE * p]!]!;
    const b = wg.cellNode[tuples[TUPLE * p + 1]!]!;
    const l = tuples[TUPLE * p + 2]!;
    const bp = tuples[TUPLE * p + 5]!;
    const ea = cursor[a]!++;
    wg.edgeTo[ea] = b;
    wg.edgeLen[ea] = l;
    wg.edgeMask[ea] = tuples[TUPLE * p + 3]!;
    ref[ea] = bp;
    const eb = cursor[b]!++;
    wg.edgeTo[eb] = a;
    wg.edgeLen[eb] = l;
    wg.edgeMask[eb] = tuples[TUPLE * p + 4]!;
    ref[eb] = bp;
    rev[eb] = 1;
  }
  // Each node's range is short, so an insertion sort by target id, moving the other values with it, is cheapest.
  for (let a = 0; a < n; a++) {
    for (let e = start[a]! + 1; e < start[a + 1]!; e++) {
      const to = wg.edgeTo[e]!;
      const len = wg.edgeLen[e]!;
      const mask = wg.edgeMask[e]!;
      const rf = ref[e]!;
      const rv = rev[e]!;
      let k = e;
      while (k > start[a]! && wg.edgeTo[k - 1]! > to) {
        wg.edgeTo[k] = wg.edgeTo[k - 1]!;
        wg.edgeLen[k] = wg.edgeLen[k - 1]!;
        wg.edgeMask[k] = wg.edgeMask[k - 1]!;
        ref[k] = ref[k - 1]!;
        rev[k] = rev[k - 1]!;
        k--;
      }
      wg.edgeTo[k] = to;
      wg.edgeLen[k] = len;
      wg.edgeMask[k] = mask;
      ref[k] = rf;
      rev[k] = rv;
    }
  }
  wg.edgePoly = new Int32Array(m + 1);
  for (let e = 0; e < m; e++) {
    const b = ref[e]!;
    wg.edgePoly[e + 1] = wg.edgePoly[e]! + (b < 0 ? 0 : list.bends[b]!.length / 2);
  }
  wg.polyXY = new Float32Array(2 * wg.edgePoly[m]!);
  for (let e = 0; e < m && list.bends.length > 0; e++) {
    const b = ref[e]!;
    if (b < 0) continue;
    const pts = list.bends[b]!;
    const at = 2 * wg.edgePoly[e]!;
    for (let k = 0; k < pts.length; k += 2) {
      const src = rev[e] === 1 ? pts.length - 2 - k : k;
      wg.polyXY[at + k] = pts[src]!;
      wg.polyXY[at + k + 1] = pts[src + 1]!;
    }
  }
}

/** Empties every cached row and source in place, for a graph whose node count did not change. */
function resetCache(c: WalkCache): void {
  c.rowSource.fill(-1);
  c.sourceRow.fill(-1);
  c.clock = 0;
}

/** Reads the travelator belts of the grid and marks their end cells. */
function setLanes(g: TerminalGrid, wg: WalkGraph): void {
  wg.lanes = travelatorLanes(g, wg.effective);
  wg.rideEnd.fill(0);
  for (const l of wg.lanes) {
    wg.rideEnd[l.a] = 1;
    wg.rideEnd[l.b] = 1;
  }
}

/** A copy of the zone access table `free`, built without prop blocking, with the edges of prop blocked cells closed. */
function propAccess(g: TerminalGrid, free: ZoneAccess): ZoneAccess {
  const acc: ZoneAccess = { h: free.h.slice(), v: free.v.slice() };
  blockPropEdges(g, acc);
  return acc;
}

/** Builds the walk nodes and the edges of one grid. */
export function buildWalkGraph(g: TerminalGrid): WalkGraph {
  const n = g.w * g.h;
  const free = zoneAccess(g, false);
  const wg: WalkGraph = {
    grid: g.id,
    x0: g.x0,
    y0: g.y0,
    w: g.w,
    h: g.h,
    cellKind: new Uint8Array(n),
    cellMain: new Int32Array(n).fill(-1),
    cellNode: new Int32Array(n).fill(-1),
    nodeCount: 0,
    nodeCell: new Int32Array(0),
    nodeX: new Int16Array(0),
    nodeY: new Int16Array(0),
    nodeKind: new Uint8Array(0),
    nodeRoom: new Int32Array(0),
    nodePX: new Float32Array(0),
    nodePY: new Float32Array(0),
    nodeSink: new Uint8Array(0),
    edgeStart: new Int32Array(1),
    edgeTo: new Int32Array(0),
    edgeLen: new Float32Array(0),
    edgeMask: new Uint8Array(0),
    edgePoly: new Int32Array(1),
    polyXY: new Float32Array(0),
    nav: buildNavGrid(g, free),
    solid: new Uint8Array(n),
    cellFixture: new Int32Array(n),
    open: new Uint8Array(n),
    subs: new Uint16Array(n),
    shut: new Uint8Array(n),
    sumShut: new Int32Array((g.w + 1) * (g.h + 1)),
    sumV: new Int32Array((g.w + 1) * (g.h + 1)),
    sumH: new Int32Array((g.w + 1) * (g.h + 1)),
    access: propAccess(g, free),
    blocked: walkBlockMask(g),
    lanes: [],
    rideEnd: new Uint8Array(n),
    effective: effectiveZones(g),
    cache: newWalkCache(0),
    staffCache: newWalkCache(0),
  };
  setLanes(g, wg);
  markSolid(g, wg);
  const rect = gridRect(g);
  fillNodes(g, wg, rect);
  compactNodes(g, wg);
  const list = newEdgeList();
  collectEdges(g, wg, rect, list);
  packEdges(wg, list);
  wg.cache = newWalkCache(wg.nodeCount);
  wg.staffCache = newWalkCache(wg.nodeCount);
  return wg;
}

/** Grows box, in logical cells, to cover both cells of every edge whose access differs between the two tables. */
function widenToChanges(g: TerminalGrid, before: ZoneAccess, after: ZoneAccess, box: { x0: number; y0: number; x1: number; y1: number }): void {
  const W = g.w;
  const cover = (x: number, y: number): void => {
    box.x0 = Math.min(box.x0, x + g.x0);
    box.y0 = Math.min(box.y0, y + g.y0);
    box.x1 = Math.max(box.x1, x + g.x0);
    box.y1 = Math.max(box.y1, y + g.y0);
  };
  for (let e = 0; e < after.h.length; e++) {
    if (before.h[e] === after.h[e]) continue;
    const x = e % W;
    const y = (e - x) / W;
    cover(x, y);
    cover(x, Math.max(0, y - 1));
  }
  for (let e = 0; e < after.v.length; e++) {
    if (before.v[e] === after.v[e]) continue;
    const x = e % (W + 1);
    const y = (e - x) / (W + 1);
    cover(x, y);
    cover(Math.max(0, x - 1), y);
  }
}

/**
 * Grows the array cell box b, inclusive, to cover every cell of a fixture that touches it: a fixture of the grid now,
 * and one the graph's cellFixture still holds from before the edit. Run before markSolid, which refills cellFixture.
 */
function footprintsAround(g: TerminalGrid, wg: WalkGraph, b: { x0: number; y0: number; x1: number; y1: number }): void {
  const R = FIXTURE_CELLS;
  const x0 = Math.max(0, b.x0);
  const y0 = Math.max(0, b.y0);
  const x1 = Math.min(g.w - 1, b.x1);
  const y1 = Math.min(g.h - 1, b.y1);
  const grow = (c: number): void => {
    const cx = c % g.w;
    const cy = (c - cx) / g.w;
    b.x0 = Math.min(b.x0, cx);
    b.y0 = Math.min(b.y0, cy);
    b.x1 = Math.max(b.x1, cx);
    b.y1 = Math.max(b.y1, cy);
  };
  for (let ay = Math.max(0, y0 - R); ay <= Math.min(g.h - 1, y1 + R); ay++) {
    for (let ax = Math.max(0, x0 - R); ax <= Math.min(g.w - 1, x1 + R); ax++) {
      const a = ay * g.w + ax;
      // Old footprints: cells whose recorded anchor also covers a cell of the box.
      const old = wg.cellFixture[a]!;
      if (old >= 0 && (ax < x0 || ay < y0 || ax > x1 || ay > y1)) {
        for (let y = y0; y <= y1 && old >= 0; y++) {
          for (let x = x0; x <= x1; x++) {
            if (wg.cellFixture[y * g.w + x] !== old) continue;
            grow(a);
            y = y1;
            break;
          }
        }
      }
      // New footprints: fixtures anchored near the box with a cell inside it.
      if (g.fixture[a] === 0 || g.fixtureRot[a]! >= TAIL_ROT) continue;
      const cells = fixtureCells(g, a);
      if (!cells.some((c) => c % g.w >= x0 && c % g.w <= x1 && Math.floor(c / g.w) >= y0 && Math.floor(c / g.w) <= y1)) continue;
      for (const c of cells) grow(c);
    }
  }
}

/**
 * Brings wg up to date after an edit that touched the logical cells from (lx0, ly0) to (lx1, ly1), both
 * inclusive. The blocks within dirtyMarginCells of the edit are recomputed in place, and the other nodes and
 * edges are kept. Every cached row is dropped on any rebuild: a shortest path tree spans every reachable node,
 * and node ids held by callers are stale after any rebuild.
 */
export function updateWalkGraph(wg: WalkGraph, g: TerminalGrid, lx0: number, ly0: number, lx1: number, ly1: number): WalkGraph {
  if (wg.x0 !== g.x0 || wg.y0 !== g.y0 || wg.w !== g.w || wg.h !== g.h) return buildWalkGraph(g);
  const M = BUSINESS.terminal.walk.dirtyMarginCells;
  const whole = gridRect(g);
  // Zone changes can reach far from the edit, so the rect also covers every edge whose access changed.
  const free = zoneAccess(g, false);
  const next = propAccess(g, free);
  const box = { x0: lx0, y0: ly0, x1: lx1, y1: ly1 };
  widenToChanges(g, wg.access, next, box);
  wg.access = next;
  wg.blocked = walkBlockMask(g);
  wg.effective = effectiveZones(g);
  const oldLanes = wg.lanes;
  setLanes(g, wg);
  // A belt reaches far past the edit, so the rect also covers both ends of every belt that changed.
  for (const l of [...oldLanes, ...wg.lanes]) {
    if (oldLanes.some((o) => o.a === l.a && o.b === l.b && o.lenM === l.lenM) && wg.lanes.some((o) => o.a === l.a && o.b === l.b && o.lenM === l.lenM)) continue;
    for (const c of [l.a, l.b]) {
      const x = (c % g.w) + g.x0;
      const y = Math.floor(c / g.w) + g.y0;
      box.x0 = Math.min(box.x0, x);
      box.y0 = Math.min(box.y0, y);
      box.x1 = Math.max(box.x1, x);
      box.y1 = Math.max(box.y1, y);
    }
  }
  // The navigation grid changes inside the box, edges whose access changed included, and over the whole footprint of
  // every fixture touching it before or after the edit, since an edit of one cell places or takes away a whole
  // footprint. The box then grows to every cell whose passable sub cells changed.
  const nb = { x0: box.x0 - g.x0 - 1, y0: box.y0 - g.y0 - 1, x1: box.x1 - g.x0 + 1, y1: box.y1 - g.y0 + 1 };
  footprintsAround(g, wg, nb);
  updateNavGrid(wg.nav, g, nb.x0, nb.y0, nb.x1, nb.y1, free);
  markSolid(g, wg, nb.x0, nb.y0, nb.x1, nb.y1);
  if (changed.x0 <= changed.x1) {
    box.x0 = Math.min(box.x0, changed.x0 + g.x0);
    box.y0 = Math.min(box.y0, changed.y0 + g.y0);
    box.x1 = Math.max(box.x1, changed.x1 + g.x0);
    box.y1 = Math.max(box.y1, changed.y1 + g.y0);
  }
  const rect: BlockRect = {
    bx0: Math.max(whole.bx0, Math.floor((box.x0 - M) / L)),
    by0: Math.max(whole.by0, Math.floor((box.y0 - M) / L)),
    bx1: Math.min(whole.bx1, Math.floor((box.x1 + M) / L)),
    by1: Math.min(whole.by1, Math.floor((box.y1 + M) / L)),
  };
  const blockCount = (r: BlockRect): number => Math.max(0, r.bx1 - r.bx0 + 1) * Math.max(0, r.by1 - r.by0 + 1);
  if (blockCount(rect) * 4 > blockCount(whole)) return buildWalkGraph(g);
  const list = newEdgeList();
  const oldNodeCount = wg.nodeCount;
  keptEdges(wg, rect, list);
  fillNodes(g, wg, rect);
  compactNodes(g, wg);
  collectEdges(g, wg, rect, list);
  packEdges(wg, list);
  if (wg.nodeCount === oldNodeCount) {
    resetCache(wg.cache);
    resetCache(wg.staffCache);
  } else {
    wg.cache = newWalkCache(wg.nodeCount);
    wg.staffCache = newWalkCache(wg.nodeCount);
  }
  return wg;
}
