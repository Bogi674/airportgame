import { BUSINESS, FIXTURE_CATALOG } from '@data/index';
import { WALL, type TerminalGrid } from './business';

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

/** Price of one opening of this kind. */
export const openingCost = (kind: number): number => BUSINESS.terminal.openingCost[OPENING_IDS[kind]!] ?? 0;

export const isOpeningWall = (w: number): boolean => OPENING_WALL.includes(w);

/** True for the three door sizes: people walk through them. */
export const isDoorWall = (w: number): boolean => w === WALL.Door || w === WALL.DoorS || w === WALL.DoorL;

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
