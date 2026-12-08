import { AIRFIELD } from '@data/index';
import { compassVector, type AirfieldPayload, type Apron, type Runway, type Taxiway } from './airfield';
import { atan2Det, TWO_PI } from './trig';
import { distToSegment, pointInPolygon, type Pt } from './geom';
import { TERMINAL_CELL_M, type TerminalGrid } from './business';
import { cellIndex, gridAxes } from './terminalOps';

/**
 * Construction grid along a runway or a taxiway segment (task T42, R1).
 * The grid is the Cities Skylines model: the player draws the runway or taxiway freely, then a
 * lattice of nodes forms along it, and placement tools snap to those nodes. Every runway carries one
 * grid anchored at threshold A along the heading from A to B, every taxiway segment carries one
 * grid anchored at its first point along the segment. The lattice has no extent; the renderer
 * culls the lines it draws to the viewport.
 */

const GRID = AIRFIELD.constructionGrid;
/** How far from its object a grid is offered and drawn. */
const SHOW_M = GRID.showWithinM;
const NO_TERMINALS: readonly TerminalGrid[] = [];

/** A snappable grid: an origin, a heading, and the spacing along and across it. */
export interface ConstructionGrid {
  /** Stable identity: `runway:<id>`, `taxi:<id>:<segment>` counting the segments from 0, `apron:<id>` or `terminal:<building>`. */
  id: string;
  kind: 'runway' | 'taxiway' | 'apron' | 'terminal';
  /** The anchor the grid is built from: threshold A, or the first point of the segment. */
  origin: Pt;
  /** Compass heading of the along axis in whole degrees. */
  headingDeg: number;
  /** Unit vector of the along axis. */
  ax: number;
  ay: number;
  /** Unit vector of the across axis, square to the left of travel: (ay, -ax). */
  cx: number;
  cy: number;
  /** Distance between neighbouring nodes along and across the grid, in meters. */
  spacingMinorM: number;
  /** Distance between highlighted lines, a whole multiple of the minor spacing. */
  spacingMajorM: number;
  /** Length of the runway or segment the grid runs along, in meters. */
  lengthM: number;
  /** Extent of the strip the grid is offered and drawn on, in meters from the origin along (ax, ay) and across (cx, cy). */
  alongMinM: number;
  alongMaxM: number;
  acrossMinM: number;
  acrossMaxM: number;
}

/** What a point snapped to a grid becomes. */
export interface GridSnap {
  /** The snapped point, always a node of the grid. */
  p: Pt;
  /** True when the snap moved the point, false when it was already on a node. */
  snapped: boolean;
  /** Heading of the grid that was used, for the tools that snap their heading too. */
  headingDeg: number;
  /** Identity of the grid that was used. */
  gridId: string;
  /** Node index along the grid heading. */
  i: number;
  /** Node index across the grid heading, positive to the left of travel. */
  j: number;
  /** True when the node is on a highlighted line in both directions. */
  major: boolean;
}

/** Whole degrees of a direction vector, as a compass heading. */
function headingOf(ux: number, uy: number): number {
  const rad = atan2Det(ux, -uy);
  const deg = (rad * 360) / TWO_PI;
  return ((Math.round(deg) % 360) + 360) % 360;
}

/** The grid of a runway: threshold A is the origin, the centerline is the i=0 line. */
function runwayGrid(r: Runway): ConstructionGrid {
  const d = compassVector(r.headingDeg);
  return {
    id: `runway:${r.id}`,
    kind: 'runway',
    origin: { x: r.x1, y: r.y1 },
    headingDeg: r.headingDeg,
    ax: d.x,
    ay: d.y,
    cx: d.y,
    cy: -d.x,
    spacingMinorM: GRID.spacingMinorM,
    spacingMajorM: GRID.spacingMajorM,
    lengthM: r.lengthM,
    alongMinM: 0,
    alongMaxM: r.lengthM,
    acrossMinM: -(r.widthM / 2 + r.shoulderM + SHOW_M),
    acrossMaxM: r.widthM / 2 + r.shoulderM + SHOW_M,
  };
}

/** The grid of one taxiway segment, or null when the segment has no length to run along. */
function segmentGrid(t: Taxiway, index: number): ConstructionGrid | null {
  const a = t.points[index];
  const b = t.points[index + 1];
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (len < 1e-9) return null;
  const ax = (b.x - a.x) / len;
  const ay = (b.y - a.y) / len;
  return {
    id: `taxi:${t.id}:${index}`,
    kind: 'taxiway',
    origin: { x: a.x, y: a.y },
    headingDeg: headingOf(ax, ay),
    ax,
    ay,
    cx: ay,
    cy: -ax,
    spacingMinorM: GRID.spacingMinorM,
    spacingMajorM: GRID.spacingMajorM,
    lengthM: len,
    alongMinM: 0,
    alongMaxM: len,
    acrossMinM: -(t.widthM / 2 + SHOW_M),
    acrossMaxM: t.widthM / 2 + SHOW_M,
  };
}

/** The grid of an apron: its longest outline edge is the along axis, or null when every edge is degenerate. */
export function apronGrid(a: Apron): ConstructionGrid | null {
  const ring = a.polygon;
  let bestLen = 1e-9;
  let best = -1;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    // Strictly longer, so a tie keeps the first edge in ring order.
    if (len > bestLen) {
      bestLen = len;
      best = i;
    }
  }
  if (best < 0) return null;
  const p = ring[best];
  const q = ring[(best + 1) % ring.length];
  const ax = (q.x - p.x) / bestLen;
  const ay = (q.y - p.y) / bestLen;
  let alongMin = Infinity;
  let alongMax = -Infinity;
  let acrossMin = Infinity;
  let acrossMax = -Infinity;
  for (const v of ring) {
    const dx = v.x - p.x;
    const dy = v.y - p.y;
    const along = dx * ax + dy * ay;
    const across = dx * ay - dy * ax;
    alongMin = Math.min(alongMin, along);
    alongMax = Math.max(alongMax, along);
    acrossMin = Math.min(acrossMin, across);
    acrossMax = Math.max(acrossMax, across);
  }
  return {
    id: `apron:${a.id}`,
    kind: 'apron',
    origin: { x: p.x, y: p.y },
    headingDeg: headingOf(ax, ay),
    ax,
    ay,
    cx: ay,
    cy: -ax,
    spacingMinorM: GRID.spacingMinorM,
    spacingMajorM: GRID.spacingMajorM,
    lengthM: bestLen,
    alongMinM: alongMin - SHOW_M,
    alongMaxM: alongMax + SHOW_M,
    acrossMinM: acrossMin - SHOW_M,
    acrossMaxM: acrossMax + SHOW_M,
  };
}

/**
 * The grid of one building, on its level 0 floor, or null when that floor has no cell. The frame is the
 * one the terminal painter uses: the origin is logical corner (0, 0), the along axis is the local x axis.
 * The local y axis points opposite to the across axis (ay, -ax), so the across bounds are mirrored.
 */
function terminalGrid(g: TerminalGrid): ConstructionGrid | null {
  const C = TERMINAL_CELL_M;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let y = g.y0; y < g.y0 + g.h; y++) {
    for (let x = g.x0; x < g.x0 + g.w; x++) {
      if (g.floor[cellIndex(g, x, y)] === 0) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (maxX < minX) return null;
  const u = gridAxes(g.headingDeg);
  return {
    id: `terminal:${g.building}`,
    kind: 'terminal',
    origin: { x: g.ox, y: g.oy },
    headingDeg: g.headingDeg,
    ax: u.ux,
    ay: u.uy,
    cx: u.uy,
    cy: -u.ux,
    spacingMinorM: GRID.spacingMinorM,
    spacingMajorM: GRID.spacingMajorM,
    lengthM: (maxX - minX + 1) * C,
    alongMinM: minX * C - SHOW_M,
    alongMaxM: (maxX + 1) * C + SHOW_M,
    acrossMinM: -(maxY + 1) * C - SHOW_M,
    acrossMaxM: -minY * C + SHOW_M,
  };
}

/** One grid per building that has a floor cell on level 0, in the order the floors are stored. */
export function terminalGrids(terminals: readonly TerminalGrid[]): ConstructionGrid[] {
  const out: ConstructionGrid[] = [];
  for (const t of terminals) {
    if (t.level !== 0) continue;
    const g = terminalGrid(t);
    if (g) out.push(g);
  }
  return out;
}

/** Per airfield payload: the grids with the version and terminals array they were built from. */
const cache = new WeakMap<AirfieldPayload, { version: number; terminals: readonly TerminalGrid[]; grids: ConstructionGrid[] }>();

/**
 * The snappable grids of an airfield: one per runway, then one per taxiway segment in the order
 * the taxiways and their points are stored, then one per apron in stored order, then one per terminal
 * building. The result is cached per airfield payload, version and terminals array, so the renderer and
 * the tools share one array until `refresh()` bumps the version or the terminals change.
 */
export function gridsFor(af: AirfieldPayload, terminals: readonly TerminalGrid[] = NO_TERMINALS): ConstructionGrid[] {
  const cached = cache.get(af);
  if (cached && cached.version === af.version && cached.terminals === terminals) return cached.grids;
  const grids: ConstructionGrid[] = [];
  for (const r of af.runways) grids.push(runwayGrid(r));
  for (const t of af.taxiways) {
    for (let i = 0; i + 1 < t.points.length; i++) {
      const g = segmentGrid(t, i);
      if (g) grids.push(g);
    }
  }
  for (const a of af.aprons ?? []) {
    const g = apronGrid(a);
    if (g) grids.push(g);
  }
  for (const g of terminalGrids(terminals)) grids.push(g);
  cache.set(af, { version: af.version, terminals, grids });
  return grids;
}

/** Half the pavement width plus shoulder of the runway or taxiway a grid runs along. */
function gridReach(g: ConstructionGrid, af: AirfieldPayload): number {
  const [, idText] = g.id.split(':');
  if (g.kind === 'runway') {
    const r = af.runways.find((x) => String(x.id) === idText);
    return r ? r.widthM / 2 + r.shoulderM : 0;
  }
  const t = af.taxiways.find((x) => String(x.id) === idText);
  return t ? t.widthM / 2 : 0;
}

/** True when the point lies on the apron's own pavement: inside the outer ring and outside every hole. */
function insideApron(a: Apron, p: Pt): boolean {
  if (!pointInPolygon(p.x, p.y, a.polygon)) return false;
  return !(a.holes ?? []).some((h) => pointInPolygon(p.x, p.y, h));
}

/**
 * Distance from a point to the edge of the object a grid belongs to, in meters. Runway and taxiway: the
 * centerline distance less the pavement half width (negative on the pavement). Apron: 0 inside the outer
 * ring, else the distance to it. Terminal: 0 inside the footprint box, else the distance to it.
 */
function objectEdgeDist(g: ConstructionGrid, af: AirfieldPayload, p: Pt): number {
  if (g.kind === 'apron') {
    const a = (af.aprons ?? []).find((x) => `apron:${x.id}` === g.id);
    if (!a) return Infinity;
    if (pointInPolygon(p.x, p.y, a.polygon)) return 0;
    let d = Infinity;
    for (let i = 0; i < a.polygon.length; i++) {
      const q = a.polygon[i];
      const r = a.polygon[(i + 1) % a.polygon.length];
      d = Math.min(d, distToSegment(p.x, p.y, q.x, q.y, r.x, r.y));
    }
    return d;
  }
  if (g.kind === 'terminal') {
    const dx = p.x - g.origin.x;
    const dy = p.y - g.origin.y;
    const along = dx * g.ax + dy * g.ay;
    const across = dx * g.cx + dy * g.cy;
    // The strip bounds are the footprint box grown by SHOW_M, so the box is the bounds shrunk by it.
    const outAlong = Math.max(g.alongMinM + SHOW_M - along, 0, along - (g.alongMaxM - SHOW_M));
    const outAcross = Math.max(g.acrossMinM + SHOW_M - across, 0, across - (g.acrossMaxM - SHOW_M));
    return Math.hypot(outAlong, outAcross);
  }
  const d = distToSegment(p.x, p.y, g.origin.x, g.origin.y, g.origin.x + g.ax * g.lengthM, g.origin.y + g.ay * g.lengthM);
  return d - gridReach(g, af);
}

/** True when the point is on the pavement of the runway or taxiway the grid runs along, within `slack`. Apron and terminal grids never are. */
export function gridOnPavement(af: AirfieldPayload, g: ConstructionGrid, p: Pt, slack: number): boolean {
  if (g.kind !== 'runway' && g.kind !== 'taxiway') return false;
  return objectEdgeDist(g, af, p) <= slack;
}

/**
 * The grid a tool offers at a point. The kept grid wins while its object edge is within showWithinM, so
 * two close grids do not flicker. Otherwise the nearest runway or taxiway whose pavement holds the point
 * (within `slack`) wins, then the first apron that holds it, then the grid whose object edge is nearest
 * within showWithinM, ties in stored order. `slack` is the screen scaled margin in meters.
 */
export function gridAt(af: AirfieldPayload, p: Pt, slack: number, kept: ConstructionGrid | null, terminals: readonly TerminalGrid[] = NO_TERMINALS): ConstructionGrid | null {
  if (kept && objectEdgeDist(kept, af, p) <= SHOW_M) return kept;
  const grids = gridsFor(af, terminals);
  let onPavement: ConstructionGrid | null = null;
  let pavementD = Infinity;
  let inApron: ConstructionGrid | null = null;
  let near: ConstructionGrid | null = null;
  let nearD = Infinity;
  for (const g of grids) {
    const d = objectEdgeDist(g, af, p);
    if (g.kind === 'runway' || g.kind === 'taxiway') {
      if (d <= slack && d < pavementD) {
        onPavement = g;
        pavementD = d;
      }
    } else if (g.kind === 'apron' && inApron === null) {
      const a = (af.aprons ?? []).find((x) => `apron:${x.id}` === g.id);
      if (a && insideApron(a, p)) inApron = g;
    }
    if (d <= SHOW_M && d < nearD) {
      near = g;
      nearD = d;
    }
  }
  return onPavement ?? inApron ?? near;
}

/** The grid with this id in the airfield's current grids, or null when there is none. */
export function gridById(af: AirfieldPayload, id: string, terminals: readonly TerminalGrid[] = NO_TERMINALS): ConstructionGrid | null {
  return gridsFor(af, terminals).find((g) => g.id === id) ?? null;
}

/** World position of a grid node. The origin is the node (0, 0). */
export function gridPoint(g: ConstructionGrid, i: number, j: number): Pt {
  const along = g.spacingMinorM * i;
  const across = g.spacingMinorM * j;
  return { x: g.origin.x + g.ax * along + g.cx * across, y: g.origin.y + g.ay * along + g.cy * across };
}

/** Snaps a point to the nearest node of a grid. */
export function snapToGrid(p: Pt, g: ConstructionGrid): GridSnap {
  const dx = p.x - g.origin.x;
  const dy = p.y - g.origin.y;
  const along = dx * g.ax + dy * g.ay;
  const across = dx * g.cx + dy * g.cy;
  // The + 0 turns a rounded negative zero into a plain zero, so node indexes stay canonical.
  const i = Math.round(along / g.spacingMinorM) + 0;
  const j = Math.round(across / g.spacingMinorM) + 0;
  const q = gridPoint(g, i, j);
  const step = g.spacingMajorM / g.spacingMinorM;
  return {
    p: q,
    snapped: q.x !== p.x || q.y !== p.y,
    headingDeg: g.headingDeg,
    gridId: g.id,
    i,
    j,
    major: i % step === 0 && j % step === 0,
  };
}

/** What a grid is called in the UI: the object's own name, and its segment when it has several. */
export interface GridLabel {
  /** A runway designator pair such as `09/27`, or a taxiway name such as `A`. */
  name: string;
  /** Segment index counting from 1, or null when the object is a single straight run. */
  segment: number | null;
}

/**
 * The player facing name of a grid, resolved from the airfield it was built from. The id carries the
 * object id and, for a taxiway, the segment index, so this is the one place that parses it.
 */
export function gridLabel(g: ConstructionGrid, af: AirfieldPayload): GridLabel {
  const [, idText, segText] = g.id.split(':');
  if (g.kind === 'terminal') return { name: `#${idText}`, segment: null };
  if (g.kind === 'apron') {
    const a = af.aprons.find((x) => String(x.id) === idText);
    return { name: a?.name ?? `#${idText}`, segment: null };
  }
  if (g.kind === 'runway') {
    const r = af.runways.find((x) => String(x.id) === idText);
    if (r && (r.nameA !== '' || r.nameB !== '')) return { name: `${r.nameA}/${r.nameB}`, segment: null };
    return { name: `#${idText}`, segment: null };
  }
  const t = af.taxiways.find((x) => String(x.id) === idText);
  if (!t) return { name: `#${idText}`, segment: null };
  const name = t.name !== '' ? t.name : `#${idText}`;
  // A taxiway of two points has a single straight run, so the segment number is noise there.
  if (t.points.length <= 2) return { name, segment: null };
  return { name, segment: Number(segText) + 1 };
}

/**
 * The origin a building on these axes takes so its cell corners land on the nodes of the nearest
 * runway or taxiway grid that runs square with it (owner, 2026-12-02, the save migration to version 48).
 * `center` picks the nearest grid. Null when no grid runs square with the building, or the origin is
 * already on a node.
 */
export function alignedOrigin(af: Pick<AirfieldPayload, 'runways' | 'taxiways' | 'version'>, ox: number, oy: number, ux: number, uy: number, center: Pt): Pt | null {
  // Square within half a degree: the dot product with one grid axis is at least cos(0.5 degrees).
  const square = 0.99996;
  let best: ConstructionGrid | null = null;
  let bestD = Infinity;
  for (const g of gridsFor(af as AirfieldPayload)) {
    if (g.kind === 'apron' || g.kind === 'terminal') continue;
    if (Math.abs(ux * g.ax + uy * g.ay) < square && Math.abs(ux * g.cx + uy * g.cy) < square) continue;
    const ex = g.origin.x + g.ax * g.lengthM;
    const ey = g.origin.y + g.ay * g.lengthM;
    const dx = ex - g.origin.x;
    const dy = ey - g.origin.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((center.x - g.origin.x) * dx + (center.y - g.origin.y) * dy) / len2));
    const d = Math.hypot(center.x - (g.origin.x + dx * t), center.y - (g.origin.y + dy * t));
    if (d < bestD) {
      bestD = d;
      best = g;
    }
  }
  if (!best) return null;
  const s = snapToGrid({ x: ox, y: oy }, best);
  return s.snapped ? s.p : null;
}
