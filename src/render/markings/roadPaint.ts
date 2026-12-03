import { GROUND, PAINT } from '@data/index';
import type { AirfieldPayload, Building, Depot } from '@shared/airfield';
import type { Pt } from '@shared/geom';
import { roadPaintGeom, type RoadPaintGeom } from '@shared/roadGeom';
import { buildRoadGraph, crossingHoldM, depotExit, headingVec, type RoadGraph } from '@shared/roadGraph';

type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

/** The paint window in meters, with `scale` device pixels per meter. */
export interface RoadWindow {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  scale: number;
}

const RP = PAINT.road;
const DP = PAINT.depot;
const BP = PAINT.building;
const HALF = GROUND.road.widthM / 2;

const lineM = (w: RoadWindow, meters: number, minPx: number): number => Math.max(meters, minPx / w.scale);

/** Whether the bounding box of `pts`, grown by `pad`, overlaps the window, so a long straight road is kept. */
function nearWindow(pts: readonly Pt[], w: RoadWindow, pad: number): boolean {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return maxX >= w.minX - pad && minX <= w.maxX + pad && maxY >= w.minY - pad && minY <= w.maxY + pad;
}

function polyline(ctx: Ctx, pts: readonly Pt[]): void {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
}

const geoms = new WeakMap<AirfieldPayload, RoadPaintGeom>();

/** The road paint geometry of the payload, computed once per payload object (it reads roads, stands, taxiways and buildings). */
function geomOf(af: AirfieldPayload): RoadPaintGeom {
  let g = geoms.get(af);
  if (!g) {
    g = roadPaintGeom(af);
    geoms.set(af, g);
  }
  return g;
}

/** Primitives farther than this outside the window are culled, in meters. */
const LINE_PAD_M = 20;

/** The road surface of every service road: a 7 m band with round joins, under the taxiway pavement it crosses. */
export function paintRoadSurface(ctx: Ctx, af: AirfieldPayload, w: RoadWindow): void {
  if ((af.roads ?? []).length === 0) return;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  ctx.strokeStyle = RP.fill;
  ctx.lineWidth = GROUND.road.widthM;
  for (const pts of geomOf(af).surfaces) {
    if (!nearWindow(pts, w, 200)) continue;
    polyline(ctx, pts);
    ctx.stroke();
  }
  fillJunctions(ctx, af, w);
  ctx.restore();
}

/** The pavement inside each junction: the corner fillets between its legs, in the road color. */
function fillJunctions(ctx: Ctx, af: AirfieldPayload, w: RoadWindow): void {
  ctx.fillStyle = RP.fill;
  for (const pts of geomOf(af).fills) {
    if (!nearWindow(pts, w, LINE_PAD_M)) continue;
    polyline(ctx, pts);
    ctx.closePath();
    ctx.fill();
  }
}

/**
 * Junctions on top of the stand strips: the junction pavement again, so a road joining a strip opens its
 * edge line, and the white kerb lines around each corner.
 */
export function paintRoadJunctions(ctx: Ctx, af: AirfieldPayload, w: RoadWindow): void {
  if ((af.roads ?? []).length === 0) return;
  ctx.save();
  fillJunctions(ctx, af, w);
  if (w.scale >= RP.minScale) {
    ctx.strokeStyle = PAINT.colors.white;
    ctx.lineWidth = lineM(w, RP.lineWidthM, RP.lineMinPx);
    for (const pts of geomOf(af).kerbLines) {
      if (!nearWindow(pts, w, LINE_PAD_M)) continue;
      polyline(ctx, pts);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Road lines on top: white edge lines, a dashed white center line, give way bars and
 * triangles, lane arrows and zebra crossings at building doors. Then at each taxiway crossing a solid white
 * hold line across the road on both sides, where vehicles wait for aircraft (GAME_DESIGN section 10).
 */
export function paintRoadLines(ctx: Ctx, af: AirfieldPayload, w: RoadWindow): void {
  if ((af.roads ?? []).length === 0 || w.scale < RP.minScale) return;
  const geom = geomOf(af);
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  ctx.strokeStyle = PAINT.colors.white;
  ctx.fillStyle = PAINT.colors.white;
  ctx.lineWidth = lineM(w, RP.lineWidthM, RP.lineMinPx);
  for (const pts of geom.edgeLines) {
    if (!nearWindow(pts, w, LINE_PAD_M)) continue;
    polyline(ctx, pts);
    ctx.stroke();
  }
  ctx.setLineDash([RP.dashM, RP.dashM]);
  for (const pts of geom.centerLines) {
    if (!nearWindow(pts, w, LINE_PAD_M)) continue;
    polyline(ctx, pts);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  for (const g of geom.giveWays) {
    if (!nearWindow(g.bar, w, LINE_PAD_M)) continue;
    ctx.lineWidth = RP.giveWayWidthM;
    ctx.setLineDash([RP.giveWayDashM, RP.giveWayDashM]);
    polyline(ctx, g.bar);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.lineWidth = lineM(w, RP.lineWidthM, RP.lineMinPx);
  for (const g of geom.giveWays) {
    if (!nearWindow(g.tri, w, LINE_PAD_M)) continue;
    polyline(ctx, g.tri);
    ctx.closePath();
    ctx.stroke();
  }
  // Each arrow is centered on its point: a shaft of arrowLenM with a head arrowWidthM wide, the head as long as it is wide.
  const half = RP.arrowLenM / 2;
  for (const a of geom.arrows) {
    if (!nearWindow([a], w, LINE_PAD_M)) continue;
    const bx = a.x + a.ux * (half - RP.arrowWidthM);
    const by = a.y + a.uy * (half - RP.arrowWidthM);
    const hw = RP.arrowWidthM / 2;
    ctx.beginPath();
    ctx.moveTo(a.x - a.ux * half, a.y - a.uy * half);
    ctx.lineTo(bx, by);
    ctx.stroke();
    polyline(ctx, [
      { x: a.x + a.ux * half, y: a.y + a.uy * half },
      { x: bx - a.uy * hw, y: by + a.ux * hw },
      { x: bx + a.uy * hw, y: by - a.ux * hw },
    ]);
    ctx.closePath();
    ctx.fill();
  }
  for (const pts of geom.zebras) {
    if (!nearWindow(pts, w, LINE_PAD_M)) continue;
    polyline(ctx, pts);
    ctx.closePath();
    ctx.fill();
  }
  // Hold lines: where the graph puts a crossing node, at the hold distance along each road leg leaving it.
  ctx.lineWidth = RP.holdWidthM;
  const e = HALF - RP.edgeInsetM;
  forEachCrossingLeg(af, (cx, cy, ux, uy, hold) => {
    const hx = cx + ux * hold;
    const hy = cy + uy * hold;
    ctx.beginPath();
    ctx.moveTo(hx - uy * e, hy + ux * e);
    ctx.lineTo(hx + uy * e, hy - ux * e);
    ctx.stroke();
  });
  ctx.restore();
}

const graphs = new WeakMap<AirfieldPayload, RoadGraph>();

/** Calls `fn` for each road leg leaving a taxiway crossing node: the node, the unit direction and the hold distance. */
function forEachCrossingLeg(af: AirfieldPayload, fn: (cx: number, cy: number, ux: number, uy: number, hold: number) => void): void {
  let g = graphs.get(af);
  if (!g) {
    g = buildRoadGraph(af);
    graphs.set(af, g);
  }
  for (let n = 0; n < g.nodeX.length; n++) {
    const tw = g.nodeCross[n];
    if (tw < 0) continue;
    const hold = crossingHoldM(af.taxiways.find((x) => x.id === tw));
    for (const e of g.adj[n]) {
      const o = g.edgeA[e] === n ? g.edgeB[e] : g.edgeA[e];
      const dx = g.nodeX[o] - g.nodeX[n];
      const dy = g.nodeY[o] - g.nodeY[n];
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len <= hold) continue;
      fn(g.nodeX[n], g.nodeY[n], dx / len, dy / len, hold);
    }
  }
}

/**
 * Where a service road crosses a taxiway, the road's tinted surface, edge lines and dashed center line carry
 * on faintly across the taxiway pavement between the two hold lines, so the road reads as continuous.
 * Painted on the taxiway pavement and under its yellow lines.
 */
export function paintRoadCrossings(ctx: Ctx, af: AirfieldPayload, w: RoadWindow): void {
  if ((af.roads ?? []).length === 0 || w.scale < RP.minScale) return;
  ctx.save();
  ctx.lineCap = 'butt';
  const e = HALF - RP.edgeInsetM;
  forEachCrossingLeg(af, (cx, cy, ux, uy, hold) => {
    if (!nearWindow([{ x: cx, y: cy }], w, hold + HALF)) return;
    const hx = cx + ux * hold;
    const hy = cy + uy * hold;
    ctx.globalAlpha = RP.crossingSurfaceAlpha;
    ctx.strokeStyle = RP.fill;
    ctx.lineWidth = GROUND.road.widthM;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(hx, hy);
    ctx.stroke();
    ctx.globalAlpha = RP.crossingLineAlpha;
    ctx.strokeStyle = PAINT.colors.white;
    ctx.lineWidth = lineM(w, RP.lineWidthM, RP.lineMinPx);
    ctx.beginPath();
    for (const side of [1, -1]) {
      ctx.moveTo(cx - uy * e * side, cy + ux * e * side);
      ctx.lineTo(hx - uy * e * side, hy + ux * e * side);
    }
    ctx.stroke();
    ctx.setLineDash([RP.dashM, RP.dashM]);
    // Half a dash each way from the node, so the two legs meet as one dash on the taxiway centerline.
    ctx.lineDashOffset = RP.dashM / 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(hx, hy);
    ctx.stroke();
    ctx.setLineDash([]);
  });
  ctx.restore();
}

/**
 * Supporting buildings (T65): the depot's shed with a roof in the kind's color and doors on the door side,
 * and for a fuel farm a bunded yard with its round tanks instead of a shed.
 */
export function paintBuildings(ctx: Ctx, buildings: readonly Building[], w: RoadWindow): void {
  for (const b of buildings) {
    if (!nearWindow([b], w, 80)) continue;
    const spec = GROUND.buildings[b.kind];
    const f = headingVec(b.headingDeg);
    const r = { x: -f.y, y: f.x };
    const hw = spec.widthM / 2;
    const hd = spec.depthM / 2;
    const at = (across: number, along: number): Pt => ({ x: b.x + r.x * across + f.x * along, y: b.y + r.y * across + f.y * along });
    const quad = (a: number, c: number, e: number, g: number): Pt[] => [at(a, e), at(c, e), at(c, g), at(a, g)];
    const fill = (pts: Pt[], color: string): void => {
      ctx.fillStyle = color;
      polyline(ctx, pts);
      ctx.closePath();
      ctx.fill();
    };
    const roof = BP.roof[b.kind];
    ctx.strokeStyle = DP.colors.outline;
    ctx.lineWidth = lineM(w, 0.1, DP.outlinePx);
    if (b.kind === 'fuelFarm') {
      // The bunded yard, then the tanks in a two by two grid with shadows.
      fill(quad(-hw, hw, -hd, hd), roof);
      polyline(ctx, quad(-hw, hw, -hd, hd));
      ctx.closePath();
      ctx.stroke();
      const rad = Math.min(hw, hd) * BP.tankFill * 0.5;
      for (const [cx, cy] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]] as const) {
        const c = at(cx * hw, cy * hd);
        ctx.fillStyle = DP.colors.shadow;
        ctx.beginPath();
        ctx.arc(c.x + DP.shadowOffsetM, c.y + DP.shadowOffsetM, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = BP.tank;
        ctx.strokeStyle = BP.tankEdge;
        ctx.beginPath();
        ctx.arc(c.x, c.y, rad, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      continue;
    }
    const front = hd - DP.apronM;
    fill(quad(-hw, hw, front, hd), DP.colors.apron);
    ctx.save();
    ctx.translate(DP.shadowOffsetM, DP.shadowOffsetM);
    fill(quad(-hw, hw, -hd, front), DP.colors.shadow);
    ctx.restore();
    fill(quad(-hw, hw, -hd, front), roof);
    const n = BP.doorCount;
    const pitch = (2 * hw) / n;
    const doorW = Math.min(DP.doorWidthM, pitch * 0.7);
    for (let i = 0; i < n; i++) {
      const c = -hw + pitch * (i + 0.5);
      fill(quad(c - doorW / 2, c + doorW / 2, front - DP.doorDepthM, front), DP.colors.door);
    }
    ctx.strokeStyle = DP.colors.outline;
    polyline(ctx, quad(-hw, hw, -hd, front));
    ctx.closePath();
    ctx.stroke();
  }
}

/** Ground handling depots: forecourt at the door side, the shed with a ridged roof, roller doors and a shadow. */
export function paintDepots(ctx: Ctx, depots: readonly Depot[], w: RoadWindow): void {
  for (const d of depots) paintDepot(ctx, d, w);
}

export function paintDepot(ctx: Ctx, d: Depot, w: RoadWindow): void {
  const f = headingVec(d.headingDeg);
  const r = { x: -f.y, y: f.x };
  const hw = GROUND.depot.widthM / 2;
  const hd = GROUND.depot.depthM / 2;
  const at = (across: number, along: number): Pt => ({ x: d.x + r.x * across + f.x * along, y: d.y + r.y * across + f.y * along });
  if (!nearWindow([at(0, 0)], w, 80)) return;
  const quad = (a: number, b: number, c: number, e: number): Pt[] => [at(a, c), at(b, c), at(b, e), at(a, e)];
  const fill = (pts: Pt[], color: string): void => {
    ctx.fillStyle = color;
    polyline(ctx, pts);
    ctx.closePath();
    ctx.fill();
  };
  const outline = lineM(w, 0.1, DP.outlinePx);
  // Forecourt of concrete in front of the doors, the shed behind it.
  const shedFront = hd - DP.apronM;
  fill(quad(-hw, hw, shedFront, hd), DP.colors.apron);
  ctx.save();
  ctx.translate(DP.shadowOffsetM, DP.shadowOffsetM);
  fill(quad(-hw, hw, -hd, shedFront), DP.colors.shadow);
  ctx.restore();
  fill(quad(-hw, hw, -hd, shedFront), DP.colors.roof);
  // Roof ridge along the building, and the eaves line.
  fill(quad(-hw, hw, -DP.ridgeWidthM / 2 - (DP.apronM / 2), DP.ridgeWidthM / 2 - DP.apronM / 2), DP.colors.ridge);
  // Roller doors on the door side, spread evenly.
  const n = DP.doorCount;
  const pitch = (2 * hw) / n;
  for (let i = 0; i < n; i++) {
    const c = -hw + pitch * (i + 0.5);
    fill(quad(c - DP.doorWidthM / 2, c + DP.doorWidthM / 2, shedFront - DP.doorDepthM, shedFront), DP.colors.door);
  }
  ctx.strokeStyle = DP.colors.outline;
  ctx.lineWidth = outline;
  polyline(ctx, quad(-hw, hw, -hd, shedFront));
  ctx.closePath();
  ctx.stroke();
  // The exit lane mouth, so the player sees where roads must join.
  const e = depotExit(d);
  ctx.fillStyle = RP.fill;
  polyline(ctx, [
    { x: e.x - r.x * HALF - f.x * GROUND.depot.exitGapM, y: e.y - r.y * HALF - f.y * GROUND.depot.exitGapM },
    { x: e.x + r.x * HALF - f.x * GROUND.depot.exitGapM, y: e.y + r.y * HALF - f.y * GROUND.depot.exitGapM },
    { x: e.x + r.x * HALF, y: e.y + r.y * HALF },
    { x: e.x - r.x * HALF, y: e.y - r.y * HALF },
  ]);
  ctx.closePath();
  ctx.fill();
}
