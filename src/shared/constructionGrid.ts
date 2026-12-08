import { AIRFIELD } from '@data/index';
import { compassVector, type AirfieldPayload, type Apron, type Runway, type Taxiway } from './airfield';
import { atan2Det, TWO_PI } from './trig';
import { distToSegment, pointInPolygon, type Pt } from './geom';

/**
 * Construction grid along a runway or a taxiway segment (task T42, R1).
 * The grid is the Cities Skylines model: the player draws the runway or taxiway freely, then a
 * lattice of nodes forms along it, and placement tools snap to those nodes. Every runway carries one
 * grid anchored at threshold A along the heading from A to B, every taxiway segment carries one
 * grid anchored at its first point along the segment. The lattice has no extent; the renderer
 * culls the lines it draws to the viewport.
 */

const GRID = AIRFIELD.constructionGrid;

/** A snappable grid: an origin, a heading, and the spacing along and across it. */
export interface ConstructionGrid {
  /** Stable identity: `runway:<id>`, `taxi:<id>:<segment>` counting the segments from 0, or `apron:<id>`. */
  id: string;
  kind: 'runway' | 'taxiway' | 'apron';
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
  };
}

/** Per airfield payload and version, so a bumped version rebuilds the grids. */
const cache = new WeakMap<AirfieldPayload, { version: number; grids: ConstructionGrid[] }>();

/**
 * The snappable grids of an airfield: one per runway, then one per taxiway segment in the order
 * the taxiways and their points are stored, then one per apron in stored order. The result is cached per airfield payload and version,
 * so the renderer and the tools share one array until `refresh()` bumps the version.
 */
export function gridsFor(af: AirfieldPayload): ConstructionGrid[] {
  const cached = cache.get(af);
  if (cached && cached.version === af.version) return cached.grids;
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
  cache.set(af, { version: af.version, grids });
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

/** Whether the point is in reach of a grid: near the centerline of a runway or taxiway, inside an apron. */
function gridInReach(g: ConstructionGrid, af: AirfieldPayload, p: Pt, slack: number): boolean {
  if (g.kind === 'apron') {
    const a = (af.aprons ?? []).find((x) => `apron:${x.id}` === g.id);
    return a !== undefined && insideApron(a, p);
  }
  const d = distToSegment(p.x, p.y, g.origin.x, g.origin.y, g.origin.x + g.ax * g.lengthM, g.origin.y + g.ay * g.lengthM);
  return d <= gridReach(g, af) + slack;
}

/**
 * The grid a tool offers at a point. The kept grid wins while it is still in reach, so two close grids do
 * not flicker. Otherwise the nearest runway or taxiway centerline in reach wins, and only when none is in
 * reach the first apron whose pavement holds the point. `slack` is the screen scaled margin in meters.
 */
export function gridAt(af: AirfieldPayload, p: Pt, slack: number, kept: ConstructionGrid | null): ConstructionGrid | null {
  if (kept && gridInReach(kept, af, p, slack)) return kept;
  let best: ConstructionGrid | null = null;
  let bestD = Infinity;
  let apronHit: ConstructionGrid | null = null;
  for (const g of gridsFor(af)) {
    if (g.kind === 'apron') {
      if (apronHit === null && gridInReach(g, af, p, slack)) apronHit = g;
      continue;
    }
    const d = distToSegment(p.x, p.y, g.origin.x, g.origin.y, g.origin.x + g.ax * g.lengthM, g.origin.y + g.ay * g.lengthM);
    if (d <= gridReach(g, af) + slack && d < bestD) {
      best = g;
      bestD = d;
    }
  }
  return best ?? apronHit;
}

/** The grid with this id in the airfield's current grids, or null when there is none. */
export function gridById(af: AirfieldPayload, id: string): ConstructionGrid | null {
  return gridsFor(af).find((g) => g.id === id) ?? null;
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
    if (g.kind === 'apron') continue;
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
