import { describe, expect, it } from 'vitest';
import { AIRFIELD, GROUND, STAND_SIZES } from '@data/index';
import { ACCEPT_COMMERCIAL, type AirfieldPayload, type Stand, type Taxiway } from '@shared/airfield';
import { buildRoadGraph, crossingHoldM, depotExit, lanePolyline, nearestOnRoad, pathTo, roadSnapPoints, roadSnapTargets, routeFromDepots, standRoadAnchors, EDGE_LANE } from '@shared/roadGraph';
import { alignGuide } from '@shared/airfieldGeom';

function payload(p: Partial<AirfieldPayload>): AirfieldPayload {
  return { version: 0, runways: [], taxiways: [], aprons: [], stands: [], holding: [], entries: [], ...p };
}

function stand(id: number, x: number, y: number, type: Stand['type'] = 'contact'): Stand {
  return { id, cost: 0, number: String(id), x, y, headingDeg: 0, type, size: 'medium', code: 'C', surface: 'concrete', pushback: 'auto', accepts: ACCEPT_COMMERCIAL };
}

describe('road graph', () => {
  it('joins the road strips of abutting contact stands into one lane', () => {
    const w = STAND_SIZES.medium.widthM;
    const g = buildRoadGraph(payload({ stands: [stand(1, 0, 0), stand(2, w, 0)] }));
    const a = standRoadAnchors(stand(1, 0, 0));
    expect(a?.ends).not.toBeNull();
    // Two strips of two edges each, sharing the middle end node.
    expect(g.edgeA.length).toBe(4);
    expect(g.edgeKind.every((k) => k === EDGE_LANE)).toBe(true);
    expect(g.nodeX.length).toBe(5);
  });

  it('routes from a depot along a drawn road to a remote stand', () => {
    const s = stand(1, 0, 0, 'remote');
    const conn = standRoadAnchors(s)!.conn;
    const depot = { id: 9, cost: 0, x: 300, y: conn.y - 200, headingDeg: 180 };
    const exit = depotExit(depot);
    const roads = [{ id: 5, cost: 0, points: [exit, { x: exit.x, y: conn.y }, conn] }];
    const g = buildRoadGraph(payload({ stands: [s], depots: [depot], roads }));
    const r = routeFromDepots(g);
    const path = pathTo(r, g.standConn[0]);
    expect(path).not.toBeNull();
    expect(path![0]).toBe(g.depotNode[0]);
    expect(path![path!.length - 1]).toBe(g.standConn[0]);
    expect(r.depot[g.standConn[0]]).toBe(0);
  });

  it('leaves a stand with no road unreached', () => {
    const s = stand(1, 0, 0, 'remote');
    const g = buildRoadGraph(payload({ stands: [s], depots: [{ id: 9, cost: 0, x: 500, y: 500, headingDeg: 0 }] }));
    expect(pathTo(routeFromDepots(g), g.standConn[0])).toBeNull();
  });

  it('puts a crossing node where a road crosses a taxiway centerline', () => {
    const tw = { id: 7, points: [{ x: -100, y: 50 }, { x: 100, y: 50 }] } as Taxiway;
    const roads = [{ id: 1, cost: 0, points: [{ x: 0, y: 0 }, { x: 0, y: 100 }] }];
    const g = buildRoadGraph(payload({ taxiways: [tw], roads }));
    const k = g.nodeCross.indexOf(7);
    expect(k).toBeGreaterThanOrEqual(0);
    expect(g.nodeY[k]).toBeCloseTo(50, 6);
    expect(g.edgeA.length).toBe(2);
  });

  it('holds vehicles clear of the crossed taxiway and its paved shoulders', () => {
    const c = AIRFIELD.codes.C;
    const paved = { widthM: c.taxiwayWidthM, code: 'C', surface: 'asphalt' } as const;
    expect(crossingHoldM(paved)).toBeCloseTo(c.taxiwayWidthM / 2 + c.taxiwayShoulderM + GROUND.crossing.holdBackM, 9);
    expect(crossingHoldM({ ...paved, surface: 'grass' })).toBeCloseTo(c.taxiwayWidthM / 2 + GROUND.crossing.holdBackM, 9);
  });

  it('splits a road where another road ends on it', () => {
    const roads = [
      { id: 1, cost: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
      { id: 2, cost: 0, points: [{ x: 40, y: 0 }, { x: 40, y: 60 }] },
    ];
    const g = buildRoadGraph(payload({ roads }));
    expect(g.edgeA.length).toBe(3);
    expect(Math.max(...g.nodeDegree)).toBe(3);
  });

  it('keeps vehicles right of the centerline', () => {
    const roads = [{ id: 1, cost: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }];
    const g = buildRoadGraph(payload({ roads }));
    const east = lanePolyline(g, [0, 1]);
    // Screen axes, y down: right of an eastbound vehicle is +y.
    expect(east[0].y).toBeCloseTo(GROUND.road.laneOffsetM, 6);
    const west = lanePolyline(g, [1, 0]);
    expect(west[0].y).toBeCloseTo(-GROUND.road.laneOffsetM, 6);
  });

  it('builds the same graph twice', () => {
    const roads = [{ id: 1, cost: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 30 }, { x: 140, y: 90 }] }];
    const p = payload({ roads, stands: [stand(1, 60, 200)] });
    expect(JSON.stringify(buildRoadGraph(p))).toBe(JSON.stringify(buildRoadGraph(p)));
  });

  it('snaps to the projection on a road segment within reach, facing the pointer', () => {
    const p = payload({ roads: [{ id: 1, cost: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }] });
    const hit = nearestOnRoad(p, { x: 40, y: 5 }, 10);
    expect(hit?.kind).toBe('roadSegment');
    expect(hit!.p.x).toBeCloseTo(40, 9);
    expect(hit!.p.y).toBeCloseTo(0, 9);
    expect(hit!.dir!.x).toBeCloseTo(0, 9);
    expect(hit!.dir!.y).toBeCloseTo(1, 9);
    expect(nearestOnRoad(p, { x: 40, y: 15 }, 10)).toBeNull();
  });

  it('lists the interior corners of a road as road vertices', () => {
    const p = payload({ roads: [{ id: 1, cost: 0, points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }] }] });
    const v = roadSnapTargets(p).filter((t) => t.kind === 'roadVertex');
    expect(v.length).toBe(1);
    expect(v[0].p).toEqual({ x: 50, y: 0 });
    expect(v[0].dir).toBeNull();
  });

  it('keeps road corners out of the points the sim snaps road ends to', () => {
    const p = payload({ roads: [{ id: 1, cost: 0, points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }] }] });
    expect(roadSnapPoints(p).some((q) => q.x === 50 && q.y === 0)).toBe(false);
    expect(roadSnapPoints(p).length).toBe(2);
  });

  it('guides a pointer in line with the extension of a road segment', () => {
    const p = payload({ roads: [{ id: 1, cost: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] }] });
    const hit = alignGuide(p, [], 150, 3, 4);
    expect(hit).not.toBeNull();
    expect(hit!.lines[0].kind).toBe('road');
    expect(hit!.lines[0].square).toBe(false);
  });

  it('joins a road to the middle of another road as a degree 3 node', () => {
    const base = { id: 1, cost: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] };
    const hit = nearestOnRoad(payload({ roads: [base] }), { x: 40, y: 5 }, 10)!;
    const g = buildRoadGraph(payload({ roads: [base, { id: 2, cost: 0, points: [hit.p, { x: 40, y: 60 }] }] }));
    const k = g.nodeX.findIndex((x, i) => Math.abs(x - 40) < 1e-6 && Math.abs(g.nodeY[i]) < 1e-6);
    expect(k).toBeGreaterThanOrEqual(0);
    expect(g.nodeDegree[k]).toBe(3);
  });

  it('joins a road to a sloped road at a point rounded to 0.5 m', () => {
    // The sim rounds the join point to 0.5 m, so it sits up to about 0.35 m off the centerline.
    const slope = { id: 1, cost: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 60 }] };
    const exact = nearestOnRoad(payload({ roads: [slope] }), { x: 37, y: 22.2 }, 10)!;
    const rounded = { x: Math.round(exact.p.x * 2) / 2, y: Math.round(exact.p.y * 2) / 2 };
    const g = buildRoadGraph(payload({ roads: [slope, { id: 2, cost: 0, points: [rounded, { x: 37, y: 80 }] }] }));
    const k = g.nodeX.findIndex((x, i) => Math.hypot(x - rounded.x, g.nodeY[i] - rounded.y) < 1);
    expect(k).toBeGreaterThanOrEqual(0);
    expect(g.nodeDegree[k]).toBe(3);
  });
});
