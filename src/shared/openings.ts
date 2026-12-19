import { BUSINESS, FIXTURE_CATALOG } from '@data/index';
import { TERMINAL_CELL_M, WALL, type TerminalGrid } from './business';

/** Door and window kinds. The index is saved in grids, so append new kinds at the end only. */
export const OPENING_IDS = ['door.s', 'door.m', 'door.l', 'window.s', 'window.m', 'window.l'] as const;

/** Wall byte an opening of each kind writes on every edge it covers. Door.m keeps the byte older saves already hold. */
export const OPENING_WALL: readonly number[] = [WALL.DoorS, WALL.Door, WALL.DoorL, WALL.WindowS, WALL.WindowM, WALL.WindowL];

/**
 * A door or window on the wall edges of a grid. x and y are the logical coordinates of its first edge, the same
 * coordinates hEdgeIndex and vEdgeIndex read, so they stay valid when the grid grows. h is 1 on a horizontal edge and 0
 * on a vertical one. A span 2 opening also covers the next edge along: x + 1 when h is 1, y + 1 when h is 0.
 */
export interface Opening {
  h: 0 | 1;
  x: number;
  y: number;
  kind: number;
  side: 0 | 1;
  flip: 0 | 1;
}

const SPANS: readonly number[] = OPENING_IDS.map((id) => FIXTURE_CATALOG.assets.find((a) => a.id === id)?.edgeSpan ?? 1);

/** Number of wall edges an opening of this kind covers, 1 or 2, from the fixture catalog. */
export const openingSpan = (kind: number): number => SPANS[kind] ?? 1;

const CLEARS: readonly number[] = OPENING_IDS.map((id) => FIXTURE_CATALOG.assets.find((a) => a.id === id)?.clearM ?? 0);

/** Clear width in meters a door of this kind leaves to walk through, centred on its edges; 0 for a window. */
export const openingClearM = (kind: number): number => CLEARS[kind] ?? 0;

/** Price of one opening of this kind. */
export const openingCost = (kind: number): number => BUSINESS.terminal.openingCost[OPENING_IDS[kind]!] ?? 0;

export const isOpeningWall = (w: number): boolean => OPENING_WALL.includes(w);

/** Wall byte lookups for per cell loops: 1 at the bytes of a door size, 0 elsewhere. Index with a wall byte. */
export const DOOR_WALL = new Uint8Array(16);
/** 1 at the bytes of a window size. */
export const WINDOW_WALL = new Uint8Array(16);
/** 1 at the bytes people cannot walk through and that never breach a zone: wall, glass and every window size. */
export const SOLID_WALL = new Uint8Array(16);
for (const w of [WALL.Door, WALL.DoorS, WALL.DoorL]) DOOR_WALL[w] = 1;
for (const w of [WALL.WindowS, WALL.WindowM, WALL.WindowL]) WINDOW_WALL[w] = 1;
for (const w of [WALL.Wall, WALL.Glass, WALL.WindowS, WALL.WindowM, WALL.WindowL]) SOLID_WALL[w] = 1;

/** True for the three door sizes: people walk through them. */
export const isDoorWall = (w: number): boolean => DOOR_WALL[w] === 1;

/** True for the three window sizes: they block walking like glass and never breach a zone. */
export const isWindowWall = (w: number): boolean => WINDOW_WALL[w] === 1;

/** Logical coordinates of every edge an opening covers, in order along the wall. */
export function openingEdges(o: Opening): [number, number][] {
  const out: [number, number][] = [];
  for (let k = 0; k < openingSpan(o.kind); k++) out.push(o.h === 1 ? [o.x + k, o.y] : [o.x, o.y + k]);
  return out;
}

/** Index into g.openings of the opening covering a logical edge, or -1. */
export function openingAt(g: TerminalGrid, h: 0 | 1, x: number, y: number): number {
  for (let i = 0; i < g.openings.length; i++) {
    const o = g.openings[i]!;
    if (o.h !== h) continue;
    for (const [ex, ey] of openingEdges(o)) if (ex === x && ey === y) return i;
  }
  return -1;
}

/** Adds an opening, keeping the list sorted by (h, y, x) so its order does not depend on the order of edits. */
export function insertOpening(g: TerminalGrid, o: Opening): void {
  let i = 0;
  while (i < g.openings.length) {
    const q = g.openings[i]!;
    if (q.h > o.h || (q.h === o.h && (q.y > o.y || (q.y === o.y && q.x > o.x)))) break;
    i++;
  }
  g.openings.splice(i, 0, o);
}

const SWINGS: readonly number[] = OPENING_IDS.map((id) => FIXTURE_CATALOG.assets.find((a) => a.id === id)?.swingRadiusM ?? 0);

/** Half the 0.6 m wall: the arc starts at the wall center line, so the wall's own half thickness adds to the radius. */
export const WALL_HALF_M = 0.3;

/** A rectangle in meters of the grid's logical frame, [x0, x1) by [y0, y1). */
export interface MeterRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The floor a door swings over, in grid meters, or null for a kind with no swing. It spans the full width of the
 * opening along its edge and runs from the wall center line out to the swing radius plus half the wall. Side 0 swings
 * toward +y on a horizontal edge and +x on a vertical one, side 1 the other way. Flip does not move it.
 */
export function swingRect(o: Opening): MeterRect | null {
  const radius = SWINGS[o.kind] ?? 0;
  if (radius <= 0) return null;
  const reach = radius + WALL_HALF_M;
  const along = openingSpan(o.kind) * TERMINAL_CELL_M;
  if (o.h === 1) {
    const line = o.y * TERMINAL_CELL_M;
    const x0 = o.x * TERMINAL_CELL_M;
    return o.side === 0 ? { x0, y0: line, x1: x0 + along, y1: line + reach } : { x0, y0: line - reach, x1: x0 + along, y1: line };
  }
  const line = o.x * TERMINAL_CELL_M;
  const y0 = o.y * TERMINAL_CELL_M;
  return o.side === 0 ? { x0: line, y0, x1: line + reach, y1: y0 + along } : { x0: line - reach, y0, x1: line, y1: y0 + along };
}

/** True when the swing of any opening on the grid overlaps the rectangle. Touching edges do not count. */
export function swingBlocksRect(g: TerminalGrid, r: MeterRect): boolean {
  for (const o of g.openings) {
    const s = swingRect(o);
    if (s && s.x0 < r.x1 && r.x0 < s.x1 && s.y0 < r.y1 && r.y0 < s.y1) return true;
  }
  return false;
}

/** The rectangle in meters of one whole logical cell. */
export const cellRectM = (x: number, y: number): MeterRect => ({ x0: x * TERMINAL_CELL_M, y0: y * TERMINAL_CELL_M, x1: (x + 1) * TERMINAL_CELL_M, y1: (y + 1) * TERMINAL_CELL_M });

/**
 * Logical cell of the bag chute behind a check in desk or bag drop at (x, y) turned rot: one step against its front.
 * dropOutCell in baggageNodes returns this cell, so the baggage network and the swing checks cannot drift apart.
 */
export function chuteCell(x: number, y: number, rot: number): [number, number] {
  const back: readonly (readonly [number, number])[] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const [dx, dy] = back[rot]!;
  return [x + dx, y + dy];
}
