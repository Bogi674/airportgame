import { TERMINAL_CELL_M, type TerminalGrid } from '@shared/business';
import type { GhostShape } from '@shared/ghost';
import { OPENING_IDS, openingSpan, swingRect, type Opening } from '@shared/openings';
import { cornerWorld, gridAxes, rectWorld, type TerminalEdit } from '@shared/terminalOps';

/** A cursor position in fractional cells of a grid. */
interface CellPoint {
  cx: number;
  cy: number;
}

/** How far from a wall center line a click still picks the door or window on it, in meters. */
const PICK_TOLERANCE_M = 0.6;

/** Half the wall thickness drawn around the span of a ghost, in meters. */
const WALL_HALF_M = 0.3;

/** Kind index of the door or window of a size: 0 small, 1 medium, 2 large. Windows follow the three doors. */
export const openingKindOf = (window: boolean, size: number): number => (window ? 3 : 0) + size;

/** True for the three window kinds. */
export const isWindowKind = (kind: number): boolean => kind >= 3;

/**
 * Tool state that arms the doors or the windows tool in the size picked last, the same for the D and W keys, the
 * cards and the context bar, so there is one path to each.
 */
export function armOpening(windows: boolean, current: number): { tSub: 'opening'; openingKind: number; wallRemove: false; hint: string; problem: null; buy: null } {
  return { tSub: 'opening', openingKind: openingKindOf(windows, openingSizeOf(current)), wallRemove: false, hint: windows ? 'hint.terminal.window' : 'hint.terminal.opening', problem: null, buy: null };
}

/** Compass direction a door swings toward, from the grid heading, the edge direction and the side. Map y runs south. */
export function swingToward(g: Pick<TerminalGrid, 'headingDeg'>, o: Pick<Opening, 'h' | 'side'>): 'north' | 'east' | 'south' | 'west' {
  const a = gridAxes(g.headingDeg);
  const sign = o.side === 0 ? 1 : -1;
  const x = sign * (o.h === 1 ? a.vx : a.ux);
  const y = sign * (o.h === 1 ? a.vy : a.uy);
  if (Math.abs(x) > Math.abs(y)) return x > 0 ? 'east' : 'west';
  return y > 0 ? 'south' : 'north';
}

/** Size index 0 to 2 of a kind, so D and W keep the size the player chose. */
export const openingSizeOf = (kind: number): number => kind % 3;

/**
 * The opening the tool would place for a cursor: on the wall edge nearest it, horizontal when the cursor is closer to a
 * horizontal grid line. A large opening covers two edges, so it starts one edge before the grid node nearest the cursor
 * and both edges lie under it.
 */
export function openingAtCursor(c: CellPoint, kind: number, side: 0 | 1, flip: 0 | 1): Opening {
  const ry = Math.round(c.cy);
  const rx = Math.round(c.cx);
  const h = Math.abs(c.cy - ry) <= Math.abs(c.cx - rx) ? 1 : 0;
  const along = h === 1 ? c.cx : c.cy;
  const first = openingSpan(kind) === 2 ? Math.round(along) - 1 : Math.floor(along);
  return h === 1 ? { h, x: first, y: ry, kind, side, flip } : { h, x: rx, y: first, kind, side, flip };
}

/** The terminal edit that places an opening. The sim reads the first edge from x0, y0 and the span from the kind. */
export function openingEdit(o: Opening): TerminalEdit {
  const span = openingSpan(o.kind);
  return { op: 'opening', x0: o.x, y0: o.y, x1: o.h === 1 ? o.x + span : o.x, y1: o.h === 1 ? o.y : o.y + span, variant: o.kind, side: o.side, flip: o.flip };
}

/** The terminal edit that mirrors the opening whose first edge is given. */
export function flipEdit(o: { h: 0 | 1; x: number; y: number }): TerminalEdit {
  return { op: 'flipOpening', x0: o.x, y0: o.y, x1: o.h === 1 ? o.x + 1 : o.x, y1: o.h === 1 ? o.y : o.y + 1, variant: 0 };
}

/** The first edge of the placed opening within reach of the cursor, or null. */
export function openingPickAt(g: TerminalGrid, c: CellPoint): { h: 0 | 1; x: number; y: number } | null {
  const tol = PICK_TOLERANCE_M / TERMINAL_CELL_M;
  for (const o of g.openings) {
    const span = openingSpan(o.kind);
    const along = o.h === 1 ? c.cx : c.cy;
    const across = o.h === 1 ? c.cy : c.cx;
    const start = o.h === 1 ? o.x : o.y;
    const line = o.h === 1 ? o.y : o.x;
    if (Math.abs(across - line) <= tol && along >= start && along <= start + span) return { h: o.h, x: o.x, y: o.y };
  }
  return null;
}

/** World outline of the wall span an opening covers, a thin rectangle around its edges. */
export function openingOutline(g: TerminalGrid, o: Opening): GhostShape {
  const span = openingSpan(o.kind);
  const half = WALL_HALF_M / TERMINAL_CELL_M;
  return o.h === 1 ? { k: 'poly', pts: rectWorld(g, o.x, o.y - half, o.x + span, o.y + half) } : { k: 'poly', pts: rectWorld(g, o.x - half, o.y, o.x + half, o.y + span) };
}

/** The kit sprite at the middle of the span, the outline, and the floor a door swings over, hatched. */
export function openingGhostShapes(g: TerminalGrid, o: Opening): GhostShape[] {
  const span = openingSpan(o.kind);
  const mid = o.h === 1 ? cornerWorld(g, o.x + span / 2, o.y) : cornerWorld(g, o.x, o.y + span / 2);
  const shapes: GhostShape[] = [];
  const swing = swingRect(o);
  if (swing) shapes.push({ k: 'hatch', pts: rectWorld(g, swing.x0 / TERMINAL_CELL_M, swing.y0 / TERMINAL_CELL_M, swing.x1 / TERMINAL_CELL_M, swing.y1 / TERMINAL_CELL_M), blocked: false });
  shapes.push({ k: 'opening', kind: o.kind, h: o.h, side: o.side, flip: o.flip, x: mid.x, y: mid.y, headingDeg: g.headingDeg });
  shapes.push(openingOutline(g, o));
  return shapes;
}

/** Catalog id of a kind, such as door.m. */
export const openingId = (kind: number): string => OPENING_IDS[kind] ?? OPENING_IDS[1]!;
