import { apronContains, overlaps } from '@shared/apronGeom';
import { BUSINESS } from '@data/index';
import type { AirfieldPayload } from './airfield';
import {
  FIXTURE_COUNT,
  FIXTURE_KEYS,
  footprintOf,
  FLOOR,
  TERMINAL_CELL_M,
  TERMINAL_CHUNK,
  TERMINAL_MARGIN,
  WALL,
  ZONE,
  FIXTURE_ZONES,
  ZONES,
  isShopFixture,
  isTenantKind,
  isBaggageFixture,
  fixtureKey,
  type FixtureKey,
  type Terminal,
  type TerminalGrid,
} from './business';
import { distToSegment, type Pt } from './geom';
import { isLeveled, levelCost } from './fixtureLevels';
import { cellsOfRect, janitorRooms, propAllowsZone, propRect, propsOnCell } from './props';
import { fixtureUseCells, fixtureUseProblem, propRectM, useMask } from './useArea';
import { labelRooms } from './terminalRooms';
import { paintTransitionPads, transitionPads } from './transitionPads';
import { OPENING_IDS, OPENING_WALL, cellRectM, chuteCell, insertOpening, openingAt, openingCost, openingEdges, openingSpan, swingBlocksRect, swingRect, type MeterRect } from './openings';
import { cosLut, sinLut } from './trig';
import { travelatorCost } from './travelator';
import { checkPoint, type BuildContext, type Problem } from './validate';

const CELL = TERMINAL_CELL_M;
/** A wall edit spans at most this many edges, a guard against runaway input only. */
const MAX_WALL_EDGES = 2000;
const DEG = Math.PI / 180;
/** Kind index of door.m in OPENING_IDS, the opening a plain Door byte stands for. */
const MEDIUM_DOOR_KIND = OPENING_IDS.indexOf('door.m');

export type TerminalOp = 'foundation' | 'floor' | 'erase' | 'wall' | 'removeWall' | 'fixture' | 'zone' | 'mode' | 'opening' | 'flipOpening';

export interface TerminalEdit {
  op: TerminalOp;
  /** Cell rectangle [x0, x1) by [y0, y1) for area ops, or the two grid line ends for walls. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Floor type, wall type or fixture id, depending on the op. */
  variant: number;
  /** Direction from anchor to tail of a two cell fixture, default 0. Ignored for one cell fixtures. */
  rot?: 0 | 1 | 2 | 3;
  /** Fixture level, 1 to 3, default 1. */
  level?: number;
  /** Fixture mode, 0 or 1, default 0. The mode op sets it from variant. */
  mode?: number;
  /** Opening op: the wall side its door swings to, default 0. */
  side?: 0 | 1;
  /** Opening op: 1 mirrors the door along the wall, default 0. The flipOpening op ignores it and toggles the stored flip. */
  flip?: 0 | 1;
}

/** Column and row step from anchor to tail for each fixture rotation. */
export const ROT_STEP: readonly (readonly [number, number])[] = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/** Step across a fixture, one quarter turn after its direction. */
export const ACROSS = (rot: number): readonly [number, number] => ROT_STEP[(rot + 1) % 4];

/** Anchor cell of the fixture covering a cell, or -1 when the cell is outside the grid or empty. */
export function fixtureAnchor(g: TerminalGrid, cell: number): number {
  if (cell < 0 || cell >= g.fixture.length || g.fixture[cell] === 0) return -1;
  const code = g.fixtureRot[cell];
  if (code < 5) return cell;
  const rot = code - 5;
  const off = g.fixtureOff[cell];
  const i = off & 15;
  const j = off >> 4;
  const [ax, ay] = ROT_STEP[rot];
  const [bx, by] = ACROSS(rot);
  const c = cellOf(g, cell);
  return cellIndex(g, c.x - i * ax - j * bx, c.y - i * ay - j * by);
}

/** Cells of the fixture anchored at a cell, in along then across order. Empty when the anchor holds no fixture. */
export function fixtureCells(g: TerminalGrid, anchor: number): number[] {
  if (anchor < 0 || anchor >= g.fixture.length || g.fixture[anchor] === 0) return [];
  const rot = g.fixtureRot[anchor] ? g.fixtureRot[anchor] - 1 : 0;
  const [along, across] = footprintOf(fixtureKey(g.fixture[anchor]), g.fixtureLevel[anchor]);
  const [ax, ay] = ROT_STEP[rot];
  const [bx, by] = ACROSS(rot);
  const c = cellOf(g, anchor);
  const out: number[] = [];
  for (let i = 0; i < along; i++) {
    for (let j = 0; j < across; j++) {
      const k = cellIndex(g, c.x + i * ax + j * bx, c.y + i * ay + j * by);
      if (k >= 0) out.push(k);
    }
  }
  return out;
}

/** Cell index of the other half of a two cell fixture, or -1 when the cell has none or it is outside the grid. */
export function fixturePartner(g: TerminalGrid, cell: number): number {
  const anchor = fixtureAnchor(g, cell);
  if (anchor < 0) return -1;
  const cells = fixtureCells(g, anchor);
  if (cells.length !== 2) return -1;
  return cells[0] === cell ? cells[1] : cells[0];
}

/** Clears one cell's fixture, its footprint and its lease. */
function clearFixtureCell(g: TerminalGrid, i: number): void {
  g.fixture[i] = 0;
  g.fixtureRot[i] = 0;
  g.fixtureOff[i] = 0;
  g.fixtureLevel[i] = 0;
  g.fixtureNo[i] = 0;
  g.fixtureMode[i] = 0;
  g.leased[i] = 0;
}

const cellKey = (x: number, y: number): string => `${x},${y}`;

/** Unit vectors of a grid: u along cell x, v along cell y (to the right of u on a map with y down). */
export function gridAxes(headingDeg: number): { ux: number; uy: number; vx: number; vy: number } {
  const a = headingDeg * DEG;
  const ux = sinLut(a);
  const uy = -cosLut(a);
  return { ux, uy, vx: -uy, vy: ux };
}

/** An empty building. Its grid is allocated as edits reach into it. */
export function newGrid(id: number, ox: number, oy: number, headingDeg: number): TerminalGrid {
  return { id, building: id, level: 0, ox, oy, headingDeg, x0: 0, y0: 0, w: 0, h: 0, floor: new Uint8Array(0), zone: new Uint8Array(0), fixture: new Uint8Array(0), fixtureRot: new Uint8Array(0), fixtureOff: new Uint8Array(0), fixtureLevel: new Uint8Array(0), fixtureNo: new Uint16Array(0), fixtureMode: new Uint8Array(0), hWall: new Uint8Array(0), vWall: new Uint8Array(0), leased: new Uint8Array(0), cost: 0, props: [], queueLines: [], openings: [] };
}

/** Fixtures with a bag chute on the cell behind them. */
const hasChute = (id: number): boolean => id === FIXTURE_KEYS.indexOf('checkIn') + 1 || id === FIXTURE_KEYS.indexOf('bagDrop') + 1;

/** True when a fixture footprint cell, a bag chute cell or a prop lies under a rectangle in grid meters. */
/** True when the wall edge above cell (x, y), or left of it when not horizontal, runs through a placed item. */
function wallCutsProp(g: TerminalGrid, horizontal: boolean, x: number, y: number): boolean {
  const ax = x * CELL;
  const ay = y * CELL;
  for (const p of g.props) {
    const pr = propRect(p);
    if (!pr) continue;
    const m = propRectM(pr);
    if (horizontal ? m.y0 < ay && ay < m.y1 && m.x0 < ax + CELL && ax < m.x1 : m.x0 < ax && ax < m.x1 && m.y0 < ay + CELL && ay < m.y1) return true;
  }
  return false;
}

/** True when a placed item stands on either cell beside the wall edge, where a door would open. */
function doorFacesProp(g: TerminalGrid, horizontal: boolean, x: number, y: number): boolean {
  const cells = horizontal ? [cellRectM(x, y - 1), cellRectM(x, y)] : [cellRectM(x - 1, y), cellRectM(x, y)];
  for (const p of g.props) {
    const pr = propRect(p);
    if (!pr) continue;
    const m = propRectM(pr);
    for (const r of cells) if (m.x0 < r.x1 && r.x0 < m.x1 && m.y0 < r.y1 && r.y0 < m.y1) return true;
  }
  return false;
}

function rectOccupied(g: TerminalGrid, r: MeterRect): boolean {
  const cx0 = Math.floor(r.x0 / CELL);
  const cx1 = Math.ceil(r.x1 / CELL) - 1;
  const cy0 = Math.floor(r.y0 / CELL);
  const cy1 = Math.ceil(r.y1 / CELL) - 1;
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const i = cellIndex(g, cx, cy);
      if (i >= 0 && g.fixture[i] !== 0) return true;
      for (const [dx, dy] of ROT_STEP) {
        const j = cellIndex(g, cx + dx, cy + dy);
        if (j < 0 || g.fixture[j] === 0 || g.fixtureRot[j]! > 4 || !hasChute(g.fixture[j]!)) continue;
        const code = g.fixtureRot[j]!;
        // A check in desk saved before T85 has code 0 and faces rot 0, as the baggage network reads it. A bag drop needs a direction.
        if (code === 0 && g.fixture[j] !== FIXTURE_KEYS.indexOf('checkIn') + 1) continue;
        const [ux, uy] = chuteCell(cx + dx, cy + dy, code === 0 ? 0 : code - 1);
        if (ux === cx && uy === cy) return true;
      }
    }
  }
  for (const p of g.props) {
    const pr = propRect(p);
    if (!pr) continue;
    const m = propRectM(pr);
    if (m.x0 < r.x1 && r.x0 < m.x1 && m.y0 < r.y1 && r.y0 < m.y1) return true;
  }
  return false;
}

/** Removes the opening covering a logical edge and clears every edge it covered. Returns true when there was one. */
function removeOpeningAt(g: TerminalGrid, h: 0 | 1, x: number, y: number): boolean {
  const i = openingAt(g, h, x, y);
  if (i < 0) return false;
  const [o] = g.openings.splice(i, 1);
  for (const [ex, ey] of openingEdges(o!)) {
    if (h === 1) {
      const k = hEdgeIndex(g, ex, ey);
      if (k >= 0) g.hWall[k] = WALL.None;
    } else {
      const k = vEdgeIndex(g, ex, ey);
      if (k >= 0) g.vWall[k] = WALL.None;
    }
  }
  return true;
}

/** The grid of one floor of one building, or undefined. */
export function gridOnLevel(grids: readonly TerminalGrid[], building: number, level: number): TerminalGrid | undefined {
  for (const g of grids) {
    if (g.building === building && g.level === level) return g;
  }
  return undefined;
}

/** Array index of a logical cell, or -1 outside the grid. */
export function cellIndex(g: TerminalGrid, x: number, y: number): number {
  const ax = x - g.x0;
  const ay = y - g.y0;
  return ax < 0 || ay < 0 || ax >= g.w || ay >= g.h ? -1 : ay * g.w + ax;
}

/** Index of the horizontal edge above logical cell (x, y), or -1 outside. y may equal the bottom row + 1. */
export function hEdgeIndex(g: TerminalGrid, x: number, y: number): number {
  const ax = x - g.x0;
  const ay = y - g.y0;
  return ax < 0 || ay < 0 || ax >= g.w || ay > g.h ? -1 : ay * g.w + ax;
}

/** Index of the vertical edge left of logical cell (x, y), or -1 outside. x may equal the right column + 1. */
export function vEdgeIndex(g: TerminalGrid, x: number, y: number): number {
  const ax = x - g.x0;
  const ay = y - g.y0;
  return ax < 0 || ay < 0 || ax > g.w || ay >= g.h ? -1 : ay * (g.w + 1) + ax;
}

/** Logical cell of an array index. */
export const cellOf = (g: TerminalGrid, i: number): { x: number; y: number } => ({ x: g.x0 + (i % g.w), y: g.y0 + Math.floor(i / g.w) });

/**
 * Grows the grid to cover logical cells [x0, x1) by [y0, y1), in whole 64 m chunks aligned to the
 * logical origin. Existing cells keep their logical coordinates.
 */
export function ensureCells(g: TerminalGrid, x0: number, y0: number, x1: number, y1: number): void {
  const C = TERMINAL_CHUNK;
  const nx0 = Math.floor(Math.min(x0, g.w > 0 ? g.x0 : x0) / C) * C;
  const ny0 = Math.floor(Math.min(y0, g.h > 0 ? g.y0 : y0) / C) * C;
  const nx1 = Math.ceil(Math.max(x1, g.w > 0 ? g.x0 + g.w : x1) / C) * C;
  const ny1 = Math.ceil(Math.max(y1, g.h > 0 ? g.y0 + g.h : y1) / C) * C;
  if (g.w > 0 && nx0 === g.x0 && ny0 === g.y0 && nx1 === g.x0 + g.w && ny1 === g.y0 + g.h) return;
  const w = nx1 - nx0;
  const h = ny1 - ny0;
  const dx = g.x0 - nx0;
  const dy = g.y0 - ny0;
  const cells = <T extends Uint8Array | Uint16Array>(src: T): T => {
    const out = new (src.constructor as new (n: number) => T)(w * h);
    for (let y = 0; y < g.h; y++) out.set(src.subarray(y * g.w, (y + 1) * g.w), (y + dy) * w + dx);
    return out;
  };
  const hEdges = new Uint8Array((h + 1) * w);
  for (let y = 0; y <= g.h && g.w > 0; y++) hEdges.set(g.hWall.subarray(y * g.w, (y + 1) * g.w), (y + dy) * w + dx);
  const vEdges = new Uint8Array(h * (w + 1));
  for (let y = 0; y < g.h; y++) vEdges.set(g.vWall.subarray(y * (g.w + 1), (y + 1) * (g.w + 1)), (y + dy) * (w + 1) + dx);
  g.floor = cells(g.floor);
  g.zone = cells(g.zone);
  g.fixture = cells(g.fixture);
  g.fixtureRot = cells(g.fixtureRot);
  g.fixtureOff = cells(g.fixtureOff);
  g.fixtureLevel = cells(g.fixtureLevel);
  g.fixtureNo = cells(g.fixtureNo);
  g.fixtureMode = cells(g.fixtureMode);
  g.leased = cells(g.leased);
  g.hWall = hEdges;
  g.vWall = vEdges;
  g.x0 = nx0;
  g.y0 = ny0;
  g.w = w;
  g.h = h;
}

/** Grid origin so that cell (cx, cy) has its corner at the world point (px, py). */
export function originFor(px: number, py: number, headingDeg: number, cx = TERMINAL_MARGIN, cy = TERMINAL_MARGIN): { ox: number; oy: number } {
  const ax = gridAxes(headingDeg);
  return { ox: px - (ax.ux * cx + ax.vx * cy) * CELL, oy: py - (ax.uy * cx + ax.vy * cy) * CELL };
}

/** World position of a grid corner (cell coordinates may be fractional). */
export function cornerWorld(g: Pick<TerminalGrid, 'ox' | 'oy' | 'headingDeg'>, cx: number, cy: number): Pt {
  const a = gridAxes(g.headingDeg);
  return { x: g.ox + (a.ux * cx + a.vx * cy) * CELL, y: g.oy + (a.uy * cx + a.vy * cy) * CELL };
}

/** Fractional cell coordinates of a world point. */
export function worldToCell(g: Pick<TerminalGrid, 'ox' | 'oy' | 'headingDeg'>, x: number, y: number): { cx: number; cy: number } {
  const a = gridAxes(g.headingDeg);
  const dx = x - g.ox;
  const dy = y - g.oy;
  return { cx: (dx * a.ux + dy * a.uy) / CELL, cy: (dx * a.vx + dy * a.vy) / CELL };
}

/** Corners of a cell rectangle in world space. */
export function rectWorld(g: Pick<TerminalGrid, 'ox' | 'oy' | 'headingDeg'>, x0: number, y0: number, x1: number, y1: number): Pt[] {
  return [cornerWorld(g, x0, y0), cornerWorld(g, x1, y0), cornerWorld(g, x1, y1), cornerWorld(g, x0, y1)];
}

/** Inclusive logical bounds of the floor cells, or null for a building with no floor. */
export function floorBounds(g: TerminalGrid): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < g.floor.length; i++) {
    if (g.floor[i] === 0) continue;
    const c = cellOf(g, i);
    if (c.x < x0) x0 = c.x;
    if (c.y < y0) y0 = c.y;
    if (c.x > x1) x1 = c.x;
    if (c.y > y1) y1 = c.y;
  }
  return x1 < x0 ? null : { x0, y0, x1, y1 };
}

export function cellCount(g: TerminalGrid): number {
  let n = 0;
  for (let i = 0; i < g.floor.length; i++) if (g.floor[i] > 0) n++;
  return n;
}

export function summarize(g: TerminalGrid): Terminal {
  const counts = Object.fromEntries(FIXTURE_KEYS.map((k) => [k, 0])) as Record<FixtureKey, number>;
  let leased = 0;
  const zones: number[] = new Array(ZONES.length).fill(0);
  for (let i = 0; i < g.zone.length; i++) if (g.floor[i] > 0) zones[g.zone[i]]++;
  for (let i = 0; i < g.fixture.length; i++) {
    const f = g.fixture[i];
    // The tail of a two cell fixture is not counted again.
    if (f > 0 && g.fixtureRot[i] < 5) {
      counts[fixtureKey(f)]++;
      if (g.leased[i] === 1) leased++;
    }
  }
  const janitor = g.props.length > 0 ? janitorRooms(g, labelRooms(g)) : { rooms: 0, cleaners: 0, misplaced: 0 };
  return { id: g.id, cells: cellCount(g), counts, zones, leased, janitor };
}

const EXIT_COST_KEYS = ['securityExit.staffed', 'securityExit.auto', 'securityExit.revolving'] as const;

/** Build cost of one fixture. Levels change the price of a security exit, a travelator and the leveled fixtures (T74). */
export function fixtureCost(id: number, level: number): number {
  const key = fixtureKey(id);
  const costs = BUSINESS.fixtureCosts;
  if (isLeveled(key)) return levelCost(key, level);
  if (key === 'securityExit') return costs[EXIT_COST_KEYS[Math.min(Math.max(level, 1), 3) - 1]];
  if (key === 'eGate' || key === 'customs') return costs[key];
  if (key === 'travelator') return travelatorCost(level);
  if (isBaggageFixture(id)) return 0;
  return isShopFixture(id) ? BUSINESS.shops[key as keyof typeof BUSINESS.shops].cost : BUSINESS.modules[key as keyof typeof BUSINESS.modules].cost;
}

/** Fixtures whose anchor code carries a direction: footprints over one cell and every transition. */


const MODE_KEYS: readonly FixtureKey[] = ['passport', 'eGate', 'security'];
/** Fixtures that became props in T76. Their ids stay in FIXTURE_KEYS, since ids are saved, but they are never built. */
export const RETIRED_KEYS: readonly FixtureKey[] = ['seating', 'toilet'];

export interface Env {
  ctx: BuildContext;
  af: AirfieldPayload;
  /** Other buildings, so two terminals never share a cell. */
  others: readonly TerminalGrid[];
}

export interface Plan {
  problem: Problem | null;
  cost: number;
  /** Cells or edges that would change. */
  changes: number;
  /** Writes the edit into the grid. Only call it on a plan without a problem. */
  apply(): void;
  /** Logical anchor cells a fixture edit places, in placement order, for the ghost (T85). */
  anchors?: { x: number; y: number }[];
}

/** True when a world point is clear of runways, taxiways and aprons, so a foundation may sit there. */
function clearOfPavement(af: AirfieldPayload, x: number, y: number): boolean {
  for (const a of af.aprons) if (apronContains(a, x, y)) return false;
  for (const r of af.runways) if (distToSegment(x, y, r.x1, r.y1, r.x2, r.y2) < r.widthM / 2 + r.shoulderM + 12) return false;
  for (const t of af.taxiways) {
    for (let i = 1; i < t.points.length; i++) if (distToSegment(x, y, t.points[i - 1].x, t.points[i - 1].y, t.points[i].x, t.points[i].y) < t.widthM / 2 + 4) return false;
  }
  return true;
}

/** Reach from a floored cell's centre to any point of the cell: half the 2 m cell diagonal, rounded up. */
const CELL_REACH_M = 2;

/** True when a polygon overlaps the footprint of a floored cell of any terminal grid. */
export function terminalOverlaps(grids: readonly TerminalGrid[], poly: readonly Pt[]): boolean {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  for (const g of grids) {
    for (let i = 0; i < g.floor.length; i++) {
      if (g.floor[i] <= 0) continue;
      const c = cellOf(g, i);
      const centre = cornerWorld(g, c.x + 0.5, c.y + 0.5);
      if (centre.x < minX - CELL_REACH_M || centre.x > maxX + CELL_REACH_M || centre.y < minY - CELL_REACH_M || centre.y > maxY + CELL_REACH_M) continue;
      const square = [cornerWorld(g, c.x, c.y), cornerWorld(g, c.x + 1, c.y), cornerWorld(g, c.x + 1, c.y + 1), cornerWorld(g, c.x, c.y + 1)];
      if (overlaps(square, poly)) return true;
    }
  }
  return false;
}

function otherHasCell(others: readonly TerminalGrid[], self: number, x: number, y: number): boolean {
  for (const o of others) {
    if (o.id === self) continue;
    const c = worldToCell(o, x, y);
    if (hasFloor(o, Math.floor(c.cx), Math.floor(c.cy))) return true;
  }
  return false;
}

const hasFloor = (g: TerminalGrid, cx: number, cy: number): boolean => {
  const i = cellIndex(g, cx, cy);
  return i >= 0 && g.floor[i] > 0;
};

/** Per cell layers of a logical cell, all zero outside the grid. */
function cellAt(g: TerminalGrid, x: number, y: number): { floor: number; zone: number; fixture: number } {
  const i = cellIndex(g, x, y);
  return i < 0 ? { floor: 0, zone: 0, fixture: 0 } : { floor: g.floor[i], zone: g.zone[i], fixture: g.fixture[i] };
}

/** Zone a floor cell is painted as, unzoned cells taking their default side. Commercial regions are compared as painted. */
function sideZone(g: TerminalGrid, i: number): number {
  if (i < 0) return ZONE.None;
  return g.zone[i] === 0 ? g.sides?.[i] || ZONE.Public : g.zone[i];
}

/**
 * Works out what an edit would cost and whether it is allowed, without changing the grid.
 * The sim and the UI previews both call this, so a preview turns red exactly when the sim refuses.
 */
export function planEdit(g: TerminalGrid, e: TerminalEdit, env: Env): Plan {
  const none = (problem: Problem): Plan => ({ problem, cost: 0, changes: 0, apply: () => undefined });
  const T = BUSINESS.terminal;
  const writes: (() => void)[] = [];
  const anchors: { x: number; y: number }[] = [];
  let cost = 0;
  const x0 = Math.min(e.x0, e.x1);
  const x1 = Math.max(e.x0, e.x1);
  const y0 = Math.min(e.y0, e.y1);
  const y1 = Math.max(e.y0, e.y1);

  if (e.op === 'mode') {
    if (e.variant !== 0 && e.variant !== 1) return none({ code: 'nothingThere' });
    const anchors: number[] = [];
    for (let cy = y0; cy < y1; cy++) {
      for (let cx = x0; cx < x1; cx++) {
        const i = cellIndex(g, cx, cy);
        if (i < 0 || g.fixture[i] === 0 || g.fixtureRot[i] >= 5) continue;
        if (MODE_KEYS.includes(fixtureKey(g.fixture[i]))) anchors.push(i);
      }
    }
    if (anchors.length === 0) return none({ code: 'nothingThere' });
    return {
      problem: null,
      cost: 0,
      changes: anchors.length,
      apply: () => {
        for (const i of anchors) for (const k of fixtureCells(g, i)) g.fixtureMode[k] = e.variant;
      },
    };
  }

  const area = e.op === 'foundation' || e.op === 'floor' || e.op === 'erase' || e.op === 'fixture' || e.op === 'zone';
  if (area) {
    if (x1 <= x0 || y1 <= y0) return none({ code: 'terminalBounds' });
    if (e.op === 'fixture' && isBaggageFixture(e.variant)) return none({ code: 'baggageNodeTool' });
    if (e.op === 'fixture' && (e.variant < 1 || e.variant > FIXTURE_COUNT)) return none({ code: 'nothingThere' });
    // Seating and toilets are props since T76: seats and washroom items on the 0.5 m grid.
    if (e.op === 'fixture' && RETIRED_KEYS.includes(fixtureKey(e.variant))) return none({ code: 'fixtureIsProp' });
    // Shops are tenant units since T32, zoned with the unit tool.
    if (e.op === 'fixture' && isTenantKind(e.variant)) return none({ code: 'useUnitTool' });
    let blocked: Problem | null = null;
    const key = e.op === 'fixture' && e.variant >= 1 && e.variant <= FIXTURE_COUNT ? fixtureKey(e.variant) : null;
    const level = e.level ?? 1;
    const mode = e.mode ?? 0;
    const rot = e.rot ?? 0;
    if (e.op === 'fixture') {
      if (!Number.isInteger(level) || level < 1 || level > 3 || (mode !== 0 && mode !== 1)) return none({ code: 'nothingThere' });
      if (!Number.isInteger(rot) || rot < 0 || rot > 3) return none({ code: 'nothingThere' });
    }
    const [along, across] = key ? footprintOf(key, level) : [1, 1];
    // Every fixture keeps its direction since T85, so a one cell fixture turns with its sprite and use area too.
    const directed = key !== null;
    // Use areas of the fixtures already placed, and of the ones this edit places, so no footprint lands on one (T85).
    const placedUse = e.op === 'fixture' ? useMask(g) : null;
    const pendingUse = new Set<string>();
    const [ax, ay] = ROT_STEP[rot];
    const [bx, by] = ACROSS(rot);
    // Cells a fixture of this edit already takes, so two anchors never claim one tail.
    const claimed = new Set<string>();
    // Cells are written by logical coordinates, after the grid has grown to cover the edit.
    const at = (cx: number, cy: number): number => cellIndex(g, cx, cy);
    for (let cy = y0; cy < y1; cy++) {
      for (let cx = x0; cx < x1; cx++) {
        const cur = cellAt(g, cx, cy);
        if (e.op === 'foundation') {
          if (cur.floor > 0) continue;
          const c = cornerWorld(g, cx + 0.5, cy + 0.5);
          const site = checkPoint(env.ctx, c.x, c.y);
          if (site) {
            blocked = blocked ?? site;
            continue;
          }
          if (!clearOfPavement(env.af, c.x, c.y)) {
            blocked = blocked ?? { code: 'terminalOnPavement' };
            continue;
          }
          if (otherHasCell(env.others, g.id, c.x, c.y)) {
            blocked = blocked ?? { code: 'terminalOverlap' };
            continue;
          }
          cost += T.foundationPerCell;
          writes.push(() => {
            g.floor[at(cx, cy)] = FLOOR.Concrete;
          });
        } else if (e.op === 'floor') {
          if (cur.floor === 0 || cur.floor === e.variant) continue;
          cost += e.variant === FLOOR.Tile ? T.tilePerCell : e.variant === FLOOR.Carpet ? T.carpetPerCell : 0;
          writes.push(() => {
            g.floor[at(cx, cy)] = e.variant;
          });
        } else if (e.op === 'fixture') {
          if (cur.floor === 0 || cur.fixture !== 0 || claimed.has(cellKey(cx, cy))) continue;
          const allowed = FIXTURE_ZONES[fixtureKey(e.variant)] ?? [];
          if (cur.zone !== 0 && !allowed.includes(cur.zone)) {
            blocked = blocked ?? { code: 'wrongZone', args: {} };
            continue;
          }
          const parts: { x: number; y: number; off: number }[] = [];
          let skip = false;
          for (let a = 0; a < along && !skip; a++) {
            for (let b = 0; b < across; b++) {
              if (a === 0 && b === 0) continue;
              const tx = cx + a * ax + b * bx;
              const ty = cy + a * ay + b * by;
              const t = cellAt(g, tx, ty);
              // A cell outside the grid or off the floor has nothing to stand on.
              if (t.floor === 0) {
                blocked = blocked ?? { code: 'terminalNeedsFoundation' };
                skip = true;
                break;
              }
              if (t.fixture !== 0 || claimed.has(cellKey(tx, ty))) {
                skip = true;
                break;
              }
              if (t.zone !== 0 && !allowed.includes(t.zone)) {
                blocked = blocked ?? { code: 'wrongZone', args: {} };
                skip = true;
                break;
              }
              parts.push({ x: tx, y: ty, off: a | (b << 4) });
            }
          }
          if (skip) continue;
          // The use area must be clear, and the footprint must stay off every use area (T85). A clash with another
          // fixture of this same edit only skips the cell, so a drag still places the ones that fit.
          const fk = fixtureKey(e.variant);
          const foot = [{ x: cx, y: cy }, ...parts];
          if (foot.some((p) => pendingUse.has(cellKey(p.x, p.y)))) continue;
          const use = fixtureUseCells(fk, level, cx, cy, rot);
          if (use.some((u) => claimed.has(cellKey(u.x, u.y)))) continue;
          const onUse = foot.some((p) => {
            const i = cellIndex(g, p.x, p.y);
            return i >= 0 && placedUse !== null && placedUse[i] === 1;
          });
          const useProblem = onUse ? { code: 'useAreaBlocked' } : fixtureUseProblem(g, fk, level, cx, cy, rot);
          if (useProblem) {
            blocked = blocked ?? useProblem;
            continue;
          }
          const ramp = hasChute(e.variant) ? chuteCell(cx, cy, rot) : null;
          if (foot.some((p) => swingBlocksRect(g, cellRectM(p.x, p.y))) || (ramp !== null && swingBlocksRect(g, cellRectM(ramp[0], ramp[1])))) {
            blocked = blocked ?? { code: 'swingBlocked' };
            continue;
          }
          // Each belt needs open floor in one zone at both ends, or it would carry no one with nothing said (T77 backlog).
          if (fk === 'travelator') {
            let endBlocked = false;
            for (let b = 0; b < across && !endBlocked; b++) {
              const s0 = cellAt(g, cx - ax + b * bx, cy - ay + b * by);
              const s1 = cellAt(g, cx + along * ax + b * bx, cy + along * ay + b * by);
              const i0 = cellIndex(g, cx - ax + b * bx, cy - ay + b * by);
              const i1 = cellIndex(g, cx + along * ax + b * bx, cy + along * ay + b * by);
              const open = (c: { floor: number; fixture: number }): boolean => c.floor > 0 && c.fixture === 0;
              if (!open(s0) || !open(s1) || sideZone(g, i0) !== sideZone(g, i1)) endBlocked = true;
            }
            if (endBlocked) {
              blocked = blocked ?? { code: 'travelatorEndBlocked' };
              continue;
            }
          }
          for (const u of use) pendingUse.add(cellKey(u.x, u.y));
          anchors.push({ x: cx, y: cy });
          for (const part of parts) claimed.add(cellKey(part.x, part.y));
          claimed.add(cellKey(cx, cy));
          cost += fixtureCost(e.variant, level);
          writes.push(() => {
            const i = at(cx, cy);
            g.fixture[i] = e.variant;
            g.fixtureRot[i] = directed ? 1 + rot : 0;
            g.fixtureOff[i] = 0;
            g.fixtureLevel[i] = level;
            g.fixtureNo[i] = 0;
            g.fixtureMode[i] = mode;
            g.leased[i] = 0;
            if (g.zone[i] === 0) g.zone[i] = allowed[0] ?? 0;
            for (const part of parts) {
              const j = at(part.x, part.y);
              g.fixture[j] = e.variant;
              g.fixtureRot[j] = 5 + rot;
              g.fixtureOff[j] = part.off;
              g.fixtureLevel[j] = level;
              g.fixtureNo[j] = 0;
              g.fixtureMode[j] = mode;
              g.leased[j] = 0;
              if (g.zone[j] === 0) g.zone[j] = allowed[0] ?? 0;
            }
          });
        } else if (e.op === 'zone') {
          if (cur.floor === 0 || cur.zone === e.variant) continue;
          if (cur.fixture !== 0 && e.variant !== 0 && !(FIXTURE_ZONES[fixtureKey(cur.fixture)] ?? []).includes(e.variant)) {
            blocked = blocked ?? { code: 'zoneHasFixture', args: {} };
            continue;
          }
          // An item must stay in a zone it allows (T76 backlog).
          if (e.variant !== 0 && propsOnCell(g, cx, cy).some((p) => !propAllowsZone(p, e.variant))) {
            blocked = blocked ?? { code: 'zoneHasProp', args: {} };
            continue;
          }
          writes.push(() => {
            g.zone[at(cx, cy)] = e.variant;
          });
        } else {
          // Erase clears floor, fixture and any wall that no longer has a floor beside it.
          if (cur.floor === 0 && cur.fixture === 0) continue;
          writes.push(() => {
            const i = at(cx, cy);
            // A multi cell fixture leaves with all its cells, which may lie outside the erased rectangle.
            const covered = fixtureCells(g, fixtureAnchor(g, i));
            g.floor[i] = 0;
            g.zone[i] = 0;
            clearFixtureCell(g, i);
            for (const k of covered) clearFixtureCell(g, k);
          });
        }
      }
    }
    if (blocked && writes.length === 0) return none(blocked);
    if (e.op === 'fixture' && (e.variant < 1 || e.variant > FIXTURE_COUNT)) return none({ code: 'nothingThere' });
    if (e.op === 'zone' && (e.variant < 0 || e.variant > ZONES.length - 1)) return none({ code: 'nothingThere' });
    if (e.op === 'floor' && e.variant !== FLOOR.Concrete && e.variant !== FLOOR.Tile && e.variant !== FLOOR.Carpet) return none({ code: 'nothingThere' });
    if (writes.length === 0) return none({ code: e.op === 'fixture' || e.op === 'floor' || e.op === 'zone' ? 'terminalNeedsFoundation' : 'nothingThere' });
    const plan: Plan = {
      problem: blocked,
      cost,
      changes: writes.length,
      anchors,
      apply: () => {
        if (e.op === 'foundation') ensureCells(g, x0, y0, x1, y1);
        for (const w of writes) w();
        // Transition fixtures carry their zone blocks (T88), painted once every fixture of the edit stands.
        if (e.op === 'fixture') {
          const fk = fixtureKey(e.variant);
          for (const a of anchors) {
            const pads = transitionPads(fk, level, mode, a.x, a.y, rot);
            if (pads) paintTransitionPads(g, pads);
          }
        }
        if (e.op === 'erase') {
          pruneWalls(g);
          // Props lose their floor with the cells under them, with no refund, as fixtures do (T76).
          g.props = g.props.filter((p) => {
            const r = propRect(p);
            if (!r) return false;
            const c = cellsOfRect(r);
            return c.x1 < x0 || c.x0 >= x1 || c.y1 < y0 || c.y0 >= y1;
          });
        }
        g.cost += cost;
      },
    };
    // A partly blocked foundation still builds the cells that are fine, but the preview shows the problem.
    return plan;
  }

  // Walls follow grid lines: horizontal when y0 === y1, vertical when x0 === x1.
  const horizontal = e.y0 === e.y1;
  const vertical = e.x0 === e.x1;
  if (horizontal === vertical) return none({ code: 'wallStraight' });

  // Mirrors the opening that covers the given edge along its wall: free, and the walls and swing do not change.
  if (e.op === 'flipOpening') {
    const hit = openingAt(g, horizontal ? 1 : 0, x0, y0);
    if (hit < 0) return none({ code: 'nothingThere' });
    return {
      problem: null,
      cost: 0,
      changes: 1,
      apply: () => {
        const o = g.openings[hit]!;
        o.flip = o.flip === 1 ? 0 : 1;
      },
    };
  }

  if (e.op === 'opening') {
    const kind = e.variant;
    if (!Number.isInteger(kind) || kind < 0 || kind >= OPENING_WALL.length) return none({ code: 'nothingThere' });
    const span = openingSpan(kind);
    const refused = span === 2 ? 'needsTwoWallEdges' : 'edgeTaken';
    const hFlag = horizontal ? 1 : 0;
    const wallArr = horizontal ? g.hWall : g.vWall;
    const spots: { idx: number }[] = [];
    for (let k = 0; k < span; k++) {
      const x = horizontal ? x0 + k : e.x0;
      const y = horizontal ? e.y0 : y0 + k;
      const idx = horizontal ? hEdgeIndex(g, x, y) : vEdgeIndex(g, x, y);
      const beside = horizontal ? hasFloor(g, x, y - 1) || hasFloor(g, x, y) : hasFloor(g, x - 1, y) || hasFloor(g, x, y);
      if (idx < 0 || !beside) return none({ code: span === 2 ? 'needsTwoWallEdges' : 'terminalNeedsFoundation' });
      const w = wallArr[idx]!;
      if (w !== WALL.None && w !== WALL.Wall && w !== WALL.Glass) return none({ code: refused });
      spots.push({ idx });
    }
    const swing = swingRect({ h: hFlag, x: horizontal ? x0 : e.x0, y: horizontal ? e.y0 : y0, kind, side: e.side ?? 0, flip: e.flip ?? 0 });
    if (swing && rectOccupied(g, swing)) return none({ code: 'swingBlocked' });
    const price = openingCost(kind);
    return {
      problem: null,
      cost: price,
      changes: span,
      apply: () => {
        for (const s of spots) wallArr[s.idx] = OPENING_WALL[kind]!;
        insertOpening(g, { h: hFlag, x: horizontal ? x0 : e.x0, y: horizontal ? e.y0 : y0, kind, side: e.side ?? 0, flip: e.flip ?? 0 });
        g.cost += price;
      },
    };
  }
  if (x1 - x0 + (y1 - y0) > MAX_WALL_EDGES) return none({ code: 'terminalTooLarge' });
  const type = e.op === 'removeWall' ? WALL.None : e.variant;
  if (e.op === 'wall' && type !== WALL.Wall && type !== WALL.Glass && type !== WALL.Door && type !== WALL.StaffDoor) return none({ code: 'nothingThere' });
  const edgeCost = type === WALL.Wall ? T.wallPerEdge : type === WALL.Glass ? T.glassPerEdge : type === WALL.Door ? T.doorPerEdge : type === WALL.StaffDoor ? T.staffDoorPerEdge : 0;
  const count = horizontal ? x1 - x0 : y1 - y0;
  // Edges over items are skipped; the first such problem only shows when no edge is written at all.
  let propProblem: Problem | null = null;
  for (let k = 0; k < count; k++) {
    // A wall only sits next to floor, so its edge is always inside the grid.
    let idx: number;
    let beside: boolean;
    if (horizontal) {
      const x = x0 + k;
      idx = hEdgeIndex(g, x, e.y0);
      beside = hasFloor(g, x, e.y0 - 1) || hasFloor(g, x, e.y0);
    } else {
      const y = y0 + k;
      idx = vEdgeIndex(g, e.x0, y);
      beside = hasFloor(g, e.x0 - 1, y) || hasFloor(g, e.x0, y);
    }
    if (idx < 0) continue;
    const arr = horizontal ? g.hWall : g.vWall;
    if (arr[idx] === type) continue;
    if (type !== WALL.None && !beside) continue;
    if (type === WALL.None && arr[idx] === 0) continue;
    // A wall laid after an item must not cut through it, and a door must not open onto one (T76 backlog).
    if (type !== WALL.None) {
      const ex = horizontal ? x0 + k : e.x0;
      const ey = horizontal ? e.y0 : y0 + k;
      if (wallCutsProp(g, horizontal, ex, ey)) {
        propProblem = propProblem ?? { code: 'wallCrossesProp' };
        continue;
      }
      if ((type === WALL.Door || type === WALL.StaffDoor) && doorFacesProp(g, horizontal, ex, ey)) {
        propProblem = propProblem ?? { code: 'doorOnProp' };
        continue;
      }
    }
    cost += edgeCost;
    const at = idx;
    const ex = horizontal ? x0 + k : e.x0;
    const ey = horizontal ? e.y0 : y0 + k;
    writes.push(() => {
      removeOpeningAt(g, horizontal ? 1 : 0, ex, ey);
      arr[at] = type;
      // A plain door byte always has its medium door opening, so the byte and the list never drift apart.
      if (type === WALL.Door) insertOpening(g, { h: horizontal ? 1 : 0, x: ex, y: ey, kind: MEDIUM_DOOR_KIND, side: 0, flip: 0 });
    });
  }
  if (writes.length === 0) return none(propProblem ?? { code: type === WALL.None ? 'nothingThere' : 'terminalNeedsFoundation' });
  return {
    problem: null,
    cost,
    changes: writes.length,
    apply: () => {
      for (const w of writes) w();
      g.cost += cost;
    },
  };
}

/** Removes wall edges that have no floor on either side. */
export function pruneWalls(g: TerminalGrid): void {
  for (let y = g.y0; y <= g.y0 + g.h; y++) {
    for (let x = g.x0; x < g.x0 + g.w; x++) {
      const i = hEdgeIndex(g, x, y);
      if (g.hWall[i] !== 0 && !hasFloor(g, x, y - 1) && !hasFloor(g, x, y)) g.hWall[i] = 0;
    }
  }
  for (let y = g.y0; y < g.y0 + g.h; y++) {
    for (let x = g.x0; x <= g.x0 + g.w; x++) {
      const i = vEdgeIndex(g, x, y);
      if (g.vWall[i] !== 0 && !hasFloor(g, x - 1, y) && !hasFloor(g, x, y)) g.vWall[i] = 0;
    }
  }
  // An opening that lost an edge goes with the rest of its edges.
  for (let i = g.openings.length - 1; i >= 0; i--) {
    const o = g.openings[i]!;
    const byte = OPENING_WALL[o.kind]!;
    const whole = openingEdges(o).every(([x, y]) => (o.h === 1 ? g.hWall[hEdgeIndex(g, x, y)] : g.vWall[vEdgeIndex(g, x, y)]) === byte);
    if (!whole) {
      const [ex, ey] = openingEdges(o)[0]!;
      removeOpeningAt(g, o.h, ex, ey);
    }
  }
}

/** Logical cell under a world point. Grids grow, so every point has a cell. */
export function cellAtWorld(g: TerminalGrid, x: number, y: number): { cx: number; cy: number } {
  const c = worldToCell(g, x, y);
  return { cx: Math.floor(c.cx), cy: Math.floor(c.cy) };
}
