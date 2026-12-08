import { PAINT } from '@data/index';
import type { Apron } from '@shared/airfield';
import { TERMINAL_CELL_M, type TerminalGrid } from '@shared/business';
import { pointInPolygon } from '@shared/geom';
import { cellIndex, cornerWorld } from '@shared/terminalOps';

type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** Exposed footprint edges as parallel arrays. Side 0 is north (-y), 1 east, 2 south, 3 west, in grid axes. */
export interface RoofEdges {
  count: number;
  cx: Int32Array;
  cy: Int32Array;
  side: Uint8Array;
  /** 1 when the cell outside the edge lies on an apron, so the edge is the face the aircraft see. */
  airside: Uint8Array;
}

const SIDE_DX = [0, 1, 0, -1];
const SIDE_DY = [-1, 0, 1, 0];

/** Lists every footprint edge that has no filled cell beyond it, in row then column then side order. */
export function roofEdges(g: TerminalGrid, isAirside: (wx: number, wy: number) => boolean): RoofEdges {
  const cap = g.w * g.h * 4;
  const out: RoofEdges = { count: 0, cx: new Int32Array(cap), cy: new Int32Array(cap), side: new Uint8Array(cap), airside: new Uint8Array(cap) };
  for (let cy = g.y0; cy < g.y0 + g.h; cy++) {
    for (let cx = g.x0; cx < g.x0 + g.w; cx++) {
      if (!(g.floor[cellIndex(g, cx, cy)] > 0)) continue;
      for (let s = 0; s < 4; s++) {
        const i = cellIndex(g, cx + SIDE_DX[s], cy + SIDE_DY[s]);
        if (i >= 0 && g.floor[i] > 0) continue;
        const p = cornerWorld(g, cx + 0.5 + SIDE_DX[s], cy + 0.5 + SIDE_DY[s]);
        const n = out.count++;
        out.cx[n] = cx;
        out.cy[n] = cy;
        out.side[n] = s;
        out.airside[n] = isAirside(p.x, p.y) ? 1 : 0;
      }
    }
  }
  return out;
}

let roofAprons: readonly Apron[] = [];
const onApron = (wx: number, wy: number): boolean => {
  for (let i = 0; i < roofAprons.length; i++) if (pointInPolygon(wx, wy, roofAprons[i].polygon)) return true;
  return false;
};

function fillFilled(ctx: Ctx, g: TerminalGrid, x0: number, y0: number, x1: number, y1: number): void {
  const C = TERMINAL_CELL_M;
  for (let cy = y0; cy <= y1; cy++) {
    let runStart = -1;
    for (let cx = x0; cx <= x1 + 1; cx++) {
      const on = cx <= x1 && g.floor[cellIndex(g, cx, cy)] > 0;
      if (on && runStart < 0) runStart = cx;
      if (!on && runStart >= 0) {
        ctx.fillRect(runStart * C, cy * C, (cx - runStart) * C, C);
        runStart = -1;
      }
    }
  }
}

function strip(ctx: Ctx, cx: number, cy: number, side: number, depth: number): void {
  const C = TERMINAL_CELL_M;
  const px = cx * C;
  const py = cy * C;
  if (side === 0) ctx.fillRect(px, py, C, depth);
  else if (side === 1) ctx.fillRect(px + C - depth, py, depth, C);
  else if (side === 2) ctx.fillRect(px, py + C - depth, C, depth);
  else ctx.fillRect(px, py, depth, C);
}

/**
 * Low zoom look of a terminal: a flat roof with an edge strip, an airside band over it and skylight rows.
 * Runs in grid space, so the caller has translated and rotated the context.
 */
export function paintRoof(ctx: Ctx, g: TerminalGrid, aprons: readonly Apron[], x0: number, y0: number, x1: number, y1: number): void {
  const C = TERMINAL_CELL_M;
  const R = PAINT.terminalRoof;
  ctx.fillStyle = R.fill;
  fillFilled(ctx, g, x0, y0, x1, y1);
  roofAprons = aprons;
  const e = roofEdges(g, onApron);
  roofAprons = [];
  ctx.fillStyle = R.edge;
  for (let n = 0; n < e.count; n++) if (e.cx[n] >= x0 && e.cx[n] <= x1 && e.cy[n] >= y0 && e.cy[n] <= y1) strip(ctx, e.cx[n], e.cy[n], e.side[n], R.edgeM);
  ctx.fillStyle = R.band;
  for (let n = 0; n < e.count; n++) if (e.airside[n] === 1 && e.cx[n] >= x0 && e.cx[n] <= x1 && e.cy[n] >= y0 && e.cy[n] <= y1) strip(ctx, e.cx[n], e.cy[n], e.side[n], R.bandM);
  // Skylight dashes on a world anchored period along the row, only where every cell under a dash is roof.
  ctx.fillStyle = R.skylight;
  const every = R.skylightRowEveryCells;
  const period = R.skylightDashM + R.skylightGapM;
  for (let cy = y0; cy <= y1; cy++) {
    if ((((cy % every) + every) % every) !== Math.floor(every / 2)) continue;
    const top = cy * C + (C - R.skylightWidthM) / 2;
    for (let s = Math.floor((x0 * C) / period) * period; s < (x1 + 1) * C; s += period) {
      const end = s + R.skylightDashM;
      if (s < x0 * C || end > (x1 + 1) * C) continue;
      let covered = true;
      for (let cx = Math.floor(s / C); cx <= Math.floor((end - 1e-6) / C) && covered; cx++) covered = g.floor[cellIndex(g, cx, cy)] > 0;
      if (covered) ctx.fillRect(s, top, R.skylightDashM, R.skylightWidthM);
    }
  }
}
