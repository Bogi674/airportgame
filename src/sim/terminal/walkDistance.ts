import { BUSINESS } from '@data/index';
import { AUD } from '@shared/terminalZones';
import type { WalkGraph } from './walkGraph';

/**
 * Cached single source walking rows. Each row holds the Dijkstra distances in metres from one source node to
 * every node. Rows are reused least recently used, so a query never allocates.
 */
export interface WalkCache {
  /** Row distances in metres, Float32. Row k is the slice from k * nodeCount, indexed by node id. */
  rows: Float32Array;
  /** Per row: the source node the row was filled from, -1 when the row is free. */
  rowSource: Int32Array;
  /** Per row: the clock value of its last use. Lower means older. */
  rowStamp: Float64Array;
  /** Per node: the row that holds it as a source, -1 when it has no row. */
  sourceRow: Int32Array;
  /** Monotonic use counter behind rowStamp. */
  clock: number;
  /** Scratch: tentative distance per node in metres, Float64. Reset by each fill. */
  dist: Float64Array;
  /** Scratch: indexed binary min heap of node ids, ordered by dist then by id. */
  heap: Int32Array;
  /** Scratch: position of each node in heap, -1 when it is not in the heap. */
  heapPos: Int32Array;
}

/**
 * A walk cache whose rows run toward their node: row k holds the distance from every node to the row's target.
 * It carries the reverse edges of the graph it was built for, so it is valid until the graph is rebuilt.
 */
export interface SampleCache extends WalkCache {
  /** Reverse adjacency in CSR form: node v lists the edges that lead into it. */
  revStart: Int32Array;
  /** Per reverse edge: the node the edge leaves. */
  revFrom: Int32Array;
  revLen: Float32Array;
  /** Per reverse edge: the AUD mask of the forward edge. */
  revMask: Uint8Array;
}

/** An empty cache for a graph of nodeCount nodes, with one row per cached source. */
export function newWalkCache(nodeCount: number): WalkCache {
  const sources = BUSINESS.terminal.walk.cacheSources;
  return {
    rows: new Float32Array(sources * nodeCount),
    rowSource: new Int32Array(sources).fill(-1),
    rowStamp: new Float64Array(sources),
    sourceRow: new Int32Array(nodeCount).fill(-1),
    clock: 0,
    dist: new Float64Array(nodeCount),
    heap: new Int32Array(nodeCount),
    heapPos: new Int32Array(nodeCount),
  };
}

/** A cache for the people sample over wg: rows are distances toward the target, over the reverse edges of wg. */
export function newSampleCache(wg: WalkGraph): SampleCache {
  const n = wg.nodeCount;
  const m = wg.edgeTo.length;
  const revStart = new Int32Array(n + 1);
  for (let e = 0; e < m; e++) revStart[wg.edgeTo[e]! + 1]! += 1;
  for (let i = 1; i <= n; i++) revStart[i]! += revStart[i - 1]!;
  const cursor = revStart.slice(0, n);
  const revFrom = new Int32Array(m);
  const revLen = new Float32Array(m);
  const revMask = new Uint8Array(m);
  for (let u = 0; u < n; u++) {
    for (let e = wg.edgeStart[u]!; e < wg.edgeStart[u + 1]!; e++) {
      const k = cursor[wg.edgeTo[e]!]!++;
      revFrom[k] = u;
      revLen[k] = wg.edgeLen[e]!;
      revMask[k] = wg.edgeMask[e]!;
    }
  }
  return { ...newWalkCache(n), revStart, revFrom, revLen, revMask };
}

/** True when heap entry a must sit above entry b: smaller distance first, then smaller id. */
function before(cache: WalkCache, a: number, b: number): boolean {
  const da = cache.dist[a]!;
  const db = cache.dist[b]!;
  return da < db || (da === db && a < b);
}

/** Moves the heap entry at index i up until its parent sits above it. */
function siftUp(cache: WalkCache, i: number): void {
  const heap = cache.heap;
  const pos = cache.heapPos;
  let k = i;
  const node = heap[k]!;
  while (k > 0) {
    const parent = (k - 1) >> 1;
    if (!before(cache, node, heap[parent]!)) break;
    heap[k] = heap[parent]!;
    pos[heap[k]!] = k;
    k = parent;
  }
  heap[k] = node;
  pos[node] = k;
}

/** Moves the heap entry at index i down until both children sit below it. */
function siftDown(cache: WalkCache, i: number, size: number): void {
  const heap = cache.heap;
  const pos = cache.heapPos;
  let k = i;
  const node = heap[k]!;
  for (;;) {
    let child = 2 * k + 1;
    if (child >= size) break;
    if (child + 1 < size && before(cache, heap[child + 1]!, heap[child]!)) child++;
    if (!before(cache, heap[child]!, node)) break;
    heap[k] = heap[child]!;
    pos[heap[k]!] = k;
    k = child;
  }
  heap[k] = node;
  pos[node] = k;
}

/**
 * Fills row from the Dijkstra distances out of source, over the edges of the CSR (start, to, len, mask) that the
 * audience may take. Over the forward edges the row is the distance from source, over the reverse edges the distance to it.
 */
function fillRow(
  n: number,
  start: Int32Array,
  to: Int32Array,
  len: Float32Array,
  mask: Uint8Array,
  sink: Uint8Array,
  cache: WalkCache,
  aud: number,
  source: number,
  row: number,
): void {
  const dist = cache.dist;
  const pos = cache.heapPos;
  dist.fill(Infinity);
  pos.fill(-1);
  dist[source] = 0;
  cache.heap[0] = source;
  pos[source] = 0;
  let size = 1;
  while (size > 0) {
    const u = cache.heap[0]!;
    size--;
    pos[u] = -1;
    if (size > 0) {
      cache.heap[0] = cache.heap[size]!;
      siftDown(cache, 0, size);
    }
    // A sink (a desk) ends or starts a walk but is never walked through.
    if (u !== source && sink[u] === 1) continue;
    const du = dist[u]!;
    for (let e = start[u]!; e < start[u + 1]!; e++) {
      // Edges this audience may not take, such as a staff door for passengers or the wrong way through a transition, are not in the layer.
      if ((mask[e]! & aud) === 0) continue;
      const v = to[e]!;
      const dv = du + len[e]!;
      if (dv >= dist[v]!) continue;
      dist[v] = dv;
      if (pos[v]! >= 0) {
        siftUp(cache, pos[v]!);
      } else {
        cache.heap[size] = v;
        pos[v] = size;
        size++;
        siftUp(cache, size - 1);
      }
    }
  }
  const base = row * n;
  for (let v = 0; v < n; v++) cache.rows[base + v] = dist[v]!;
}

/** The row that holds the distances from source over the CSR arrays (start, to, len, mask), filling it first when it is not cached. */
function rowFor(
  n: number,
  start: Int32Array,
  to: Int32Array,
  len: Float32Array,
  mask: Uint8Array,
  sink: Uint8Array,
  cache: WalkCache,
  aud: number,
  source: number,
): number {
  let row = cache.sourceRow[source]!;
  if (row < 0) {
    row = cache.rowSource.indexOf(-1);
    if (row < 0) {
      row = 0;
      for (let k = 1; k < cache.rowSource.length; k++) {
        if (cache.rowStamp[k]! < cache.rowStamp[row]!) row = k;
      }
      cache.sourceRow[cache.rowSource[row]!] = -1;
    }
    cache.rowSource[row] = source;
    cache.sourceRow[source] = row;
    fillRow(n, start, to, len, mask, sink, cache, aud, source, row);
  }
  cache.rowStamp[row] = ++cache.clock;
  return row;
}

/**
 * Offset into cache.rows of the row that holds every node's distance to target for an audience, passengers by default, filling it when needed.
 * -1 unless target is an integer node id. rows[base + v] is the distance from v to target, found over the reverse
 * edges, so a one way edge counts only in its own direction.
 */
export function distanceRowIn(wg: WalkGraph, cache: SampleCache, target: number, aud: number = AUD.Pax): number {
  if (!Number.isInteger(target) || target < 0 || target >= wg.nodeCount) return -1;
  return rowFor(wg.nodeCount, cache.revStart, cache.revFrom, cache.revLen, cache.revMask, wg.nodeSink, cache, aud, target) * wg.nodeCount;
}

/**
 * The edge out of node u that descends the distance row at base the most: the lowest edge length plus
 * remaining distance among edges that lead closer to the target and that the audience may take. -1 when no edge does.
 */
export function nextEdge(wg: WalkGraph, rows: Float32Array, base: number, u: number, aud: number = AUD.Pax): number {
  const du = rows[base + u]!;
  let best = -1;
  let bestCost = Infinity;
  for (let e = wg.edgeStart[u]!; e < wg.edgeStart[u + 1]!; e++) {
    if ((wg.edgeMask[e]! & aud) === 0) continue;
    const v = wg.edgeTo[e]!;
    const dv = rows[base + v]!;
    // A sink is a step only as the target itself, at distance 0.
    if (!(dv < du) || (dv > 0 && wg.nodeSink[v] === 1)) continue;
    const cost = wg.edgeLen[e]! + dv;
    if (cost < bestCost) {
      bestCost = cost;
      best = e;
    }
  }
  return best;
}

/**
 * Walking distance in metres from walk node from to walk node to, or Infinity when either id is not a node or no walk
 * joins them for that audience, passengers by default. The graph is directed, so the row of from answers and the
 * distance back can differ. Passengers and staff each have their own cached rows.
 */
export function walkDistance(wg: WalkGraph, from: number, to: number, aud: number = AUD.Pax): number {
  const n = wg.nodeCount;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= n || to >= n) return Infinity;
  if (from === to) return 0;
  // Any audience other than staff uses the passenger rows, so callers pass AUD.Pax or AUD.Staff only.
  const cache = aud === AUD.Staff ? wg.staffCache : wg.cache;
  const row = rowFor(n, wg.edgeStart, wg.edgeTo, wg.edgeLen, wg.edgeMask, wg.nodeSink, cache, aud, from);
  return cache.rows[row * n + to]!;
}

const NEAR_DX = Int8Array.of(-1, 1, 0, 0);
const NEAR_DY = Int8Array.of(0, 0, -1, 1);

/**
 * Walk node that a person in array cell cell walks from: the cell's own node, or the node of its lattice
 * group, or for a solid cell the group of an open neighbour. -1 when the cell is outside the grid, has no floor or no such neighbour.
 */
export function nearestNode(wg: WalkGraph, cell: number): number {
  if (!Number.isInteger(cell) || cell < 0 || cell >= wg.cellMain.length) return -1;
  const own = wg.cellNode[cell]!;
  if (own >= 0) return own;
  const main = wg.cellMain[cell]!;
  if (main >= 0) return wg.cellNode[main]!;
  if (wg.solid[cell] !== 1) return -1;
  // A solid cell (a seat, a lane, a desk's tail) walks from the group of its first open neighbour in -x, +x, -y, +y order.
  const x = cell % wg.w;
  const y = (cell - x) / wg.w;
  for (let d = 0; d < 4; d++) {
    const nx = x + NEAR_DX[d]!;
    const ny = y + NEAR_DY[d]!;
    if (nx < 0 || ny < 0 || nx >= wg.w || ny >= wg.h) continue;
    const m = wg.cellMain[ny * wg.w + nx]!;
    if (m >= 0) return wg.cellNode[m]!;
  }
  return -1;
}
