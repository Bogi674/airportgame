import { AUD } from '@shared/terminalZones';
import type { WalkGraph } from '../terminal/walkGraph';
import { distanceRowIn, nextEdge, type SampleCache } from '../terminal/walkDistance';

/** Length of the out array of routePoint. */
export const ROUTE_OUT = 6;

/** Array index of a logical cell of the graph's grid, or -1 outside it. */
export function cellAt(wg: WalkGraph, lx: number, ly: number): number {
  const ax = lx - wg.x0;
  const ay = ly - wg.y0;
  return ax < 0 || ay < 0 || ax >= wg.w || ay >= wg.h ? -1 : ay * wg.w + ax;
}

/**
 * Point a fraction f along edge e, from node u to node v, left in out[0] and out[1] in logical cell units, with the
 * direction of the leg in use in out[2] and out[3]. The edge runs from the route point of u through its bends to the
 * route point of v (PX9).
 */
function edgePoint(wg: WalkGraph, e: number, u: number, v: number, f: number, out: Float64Array): void {
  const b0 = wg.edgePoly[e]!;
  const b1 = wg.edgePoly[e + 1]!;
  const count = b1 - b0 + 2;
  const px = (k: number): number => (k === 0 ? wg.nodePX[u]! : k === count - 1 ? wg.nodePX[v]! : wg.polyXY[2 * (b0 + k - 1)]!);
  const py = (k: number): number => (k === 0 ? wg.nodePY[u]! : k === count - 1 ? wg.nodePY[v]! : wg.polyXY[2 * (b0 + k - 1) + 1]!);
  let total = 0;
  for (let k = 1; k < count; k++) total += Math.hypot(px(k) - px(k - 1), py(k) - py(k - 1));
  let left = Math.max(0, f) * total;
  for (let k = 1; k < count; k++) {
    const ex = px(k) - px(k - 1);
    const ey = py(k) - py(k - 1);
    const leg = Math.hypot(ex, ey);
    if (left <= leg || k === count - 1) {
      const t = leg > 0 ? Math.min(1, left / leg) : 0;
      out[0] = px(k - 1) + ex * t;
      out[1] = py(k - 1) + ey * t;
      out[2] = ex;
      out[3] = ey;
      return;
    }
    left -= leg;
  }
}

/**
 * Point on the route from node `from` to node `to` after s metres of walking, found by descending the distance
 * row of `to`. `walked` is the route length already covered when `from` was reached, so a caller can resume
 * from a node of an earlier call. Writes [x, y, ex, ey, node, walked] to out: the point in logical cell units,
 * the direction of the leg in use, and the last node passed with the length walked up to it. Each edge is walked
 * along its bends on the navigation grid, so a route goes around desks, seats and queue lanes (PX9).
 * Returns 1 while on the way, 0 at the target, -1 when there is no route. `aud` picks the audience whose edges may be used.
 */
export function routePoint(
  wg: WalkGraph,
  cache: SampleCache,
  from: number,
  walked: number,
  to: number,
  s: number,
  out: Float64Array,
  aud: number = AUD.Pax,
): number {
  const n = wg.nodeCount;
  if (!Number.isInteger(from) || from < 0 || from >= n) return -1;
  const base = distanceRowIn(wg, cache, to, aud);
  if (base < 0 || cache.rows[base + from] === Infinity) return -1;
  let acc = walked;
  let u = from;
  let ex = 0;
  let ey = 0;
  for (let hops = 0; u !== to; hops++) {
    if (hops >= n) return -1;
    const e = nextEdge(wg, cache.rows, base, u, aud);
    if (e < 0) return -1;
    const v = wg.edgeTo[e]!;
    const len = wg.edgeLen[e]!;
    if (s - acc < len) {
      edgePoint(wg, e, u, v, len > 0 ? (s - acc) / len : 0, out);
      out[4] = u;
      out[5] = acc;
      return 1;
    }
    // The last leg of the edge, so the target is faced the way it was reached.
    const last = wg.edgePoly[e + 1]! - 1;
    ex = wg.nodePX[v]! - (last >= wg.edgePoly[e]! ? wg.polyXY[2 * last]! : wg.nodePX[u]!);
    ey = wg.nodePY[v]! - (last >= wg.edgePoly[e]! ? wg.polyXY[2 * last + 1]! : wg.nodePY[u]!);
    acc += len;
    u = v;
  }
  out[0] = wg.nodePX[to]!;
  out[1] = wg.nodePY[to]!;
  out[2] = ex;
  out[3] = ey;
  out[4] = to;
  out[5] = acc;
  return 0;
}
