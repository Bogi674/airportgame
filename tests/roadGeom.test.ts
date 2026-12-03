import { describe, expect, it } from 'vitest';
import { GROUND } from '@data/index';
import type { AirfieldPayload } from '../src/shared/airfield';
import { buildRoadGraph } from '../src/shared/roadGraph';
import { cutRuns, doorZebra, laneArrows, offsetRoad, roadJunctions, roadPaintGeom, roundedRoad } from '../src/shared/roadGeom';

const road = (id: number, ...pts: [number, number][]) => ({ id, cost: 0, points: pts.map(([x, y]) => ({ x, y })) });
const field = (...roads: ReturnType<typeof road>[]) => ({ roads, stands: [], taxiways: [] }) as unknown as AirfieldPayload;
const minX = (run: { x: number }[]) => Math.min(...run.map((p) => p.x));
const maxX = (run: { x: number }[]) => Math.max(...run.map((p) => p.x));

const straight = (len: number) => roundedRoad([{ x: 0, y: 0 }, { x: len, y: 0 }]);

describe('roadGeom', () => {
  it('rounds an L corner with the bend radius and increasing arc length', () => {
    const line = roundedRoad([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }]);
    const r = GROUND.road.bendRadiusM;
    const cx = 50 - r;
    const cy = r;
    const arc = line.pts.filter((p) => p.x > cx + 0.01 && p.y < cy - 0.01);
    expect(arc.length).toBeGreaterThan(3);
    for (const p of arc) expect(Math.hypot(p.x - cx, p.y - cy)).toBeCloseTo(r, 1);
    for (let i = 1; i < line.cum.length; i++) expect(line.cum[i]).toBeGreaterThan(line.cum[i - 1]);
  });

  it('offsets to the right by d on a straight part', () => {
    const off = offsetRoad(straight(100), 3);
    for (const p of off) expect(p.y).toBeCloseTo(3, 6);
  });

  it('cuts an interval out of a straight line', () => {
    const line = straight(100);
    const runs = cutRuns(line.pts, line.cum, [[10, 20]]);
    expect(runs).toHaveLength(2);
    expect(runs[0][runs[0].length - 1].x).toBeCloseTo(10, 6);
    expect(runs[1][0].x).toBeCloseTo(20, 6);
  });

  it('puts two arrows per position, the right one on the right side', () => {
    const arrows = laneArrows(straight(200), []);
    expect(arrows.length % 2).toBe(0);
    expect(arrows.length).toBeGreaterThan(0);
    expect(arrows[0].ux).toBeCloseTo(1, 6);
    expect(arrows[0].y).toBeCloseTo(GROUND.road.laneOffsetM, 6);
    expect(arrows[1].ux).toBeCloseTo(-1, 6);
    expect(arrows[1].y).toBeCloseTo(-GROUND.road.laneOffsetM, 6);
  });

  it('makes door zebras only when an end is on the door', () => {
    const line = straight(100);
    expect(doorZebra(line, { x: 0, y: 0.5 }).length).toBeGreaterThan(0);
    expect(doorZebra(line, { x: 100, y: 0 }).length).toBeGreaterThan(0);
    expect(doorZebra(line, { x: 50, y: 0 })).toEqual([]);
  });

  it('is deterministic', () => {
    const af = field(road(1, [0, 0], [80, 0], [80, 90]));
    expect(roadPaintGeom(af)).toEqual(roadPaintGeom(af));
  });

  it('builds a T junction with cuts and a give way mark', () => {
    const af = field(road(1, [0, 0], [100, 0]), road(2, [50, 0], [50, 60]));
    const js = roadJunctions(af);
    expect(js).toHaveLength(1);
    const j = js[0];
    expect(j.legs).toHaveLength(3);
    for (const leg of j.legs) {
      expect(leg.ends).toBe(leg.road === 1);
      expect(leg.giveWay).toBe(leg.road === 1);
    }
    expect(j.fill.some((p) => p.x === 50 && p.y === 0)).toBe(true);
    const g = roadPaintGeom(af);
    expect(g.giveWays).toHaveLength(1);
    expect(g.fills).toHaveLength(1);
    const half = GROUND.road.widthM / 2;
    // Road A keeps its center line whole.
    const centerA = g.centerLines.filter((r) => minX(r) < 1);
    expect(centerA).toHaveLength(1);
    expect(maxX(centerA[0])).toBeCloseTo(100, 6);
    // Road A's edge line on the B side (y positive) is cut around x 50, the far side is not.
    const near = g.edgeLines.filter((r) => r.every((p) => p.y > 0 && p.y < half) && maxX(r) > 5 && minX(r) < 95);
    const far = g.edgeLines.filter((r) => r.every((p) => p.y < 0));
    expect(far).toHaveLength(1);
    expect(near.length).toBeGreaterThanOrEqual(2);
    expect(near.some((r) => Math.abs(maxX(r) - 50) < 12 && maxX(r) < 50)).toBe(true);
    expect(near.some((r) => Math.abs(minX(r) - 50) < 12 && minX(r) > 50)).toBe(true);
    // Road B has its center and both edges cut from its start.
    const bLines = [...g.centerLines, ...g.edgeLines].filter((r) => r.every((p) => Math.abs(p.x - 50) <= half));
    expect(bLines).toHaveLength(3);
    for (const r of bLines) expect(Math.min(...r.map((p) => p.y))).toBeGreaterThan(2);
  });

  it('builds four kerbs at an X crossing and none for a straight join', () => {
    const x = field(road(1, [0, 50], [100, 50]), road(2, [50, 0], [50, 100]));
    expect(roadJunctions(x)[0].kerbLines).toHaveLength(4);
    const line = field(road(1, [0, 0], [50, 0]), road(2, [50, 0], [100, 0]));
    expect(roadJunctions(line)).toHaveLength(0);
  });

  it('records the road of every graph edge', () => {
    const g = buildRoadGraph(field(road(1, [0, 0], [100, 0]), road(2, [50, 0], [50, 60])));
    expect(g.edgeRoad).toHaveLength(g.edgeA.length);
    expect(g.edgeRoad.every((r) => r === 0 || r === 1)).toBe(true);
  });

  it('keeps arrows off a T node on the through road', () => {
    const af = field(road(1, [0, 0], [200, 0]), road(2, [30, 0], [30, 60]));
    const arrows = roadPaintGeom(af).arrows;
    const half = GROUND.road.widthM / 2;
    expect(arrows.length).toBeGreaterThan(0);
    for (const a of arrows) expect(Math.abs(a.x - 30) > half || Math.abs(a.y) > half + GROUND.road.laneOffsetM + 1).toBe(true);
  });

  it('cuts the same for a side road drawn toward the node', () => {
    const af = field(road(1, [0, 0], [100, 0]), road(2, [50, 60], [50, 0]));
    const j = roadJunctions(af)[0];
    expect(j.legs.filter((l) => l.giveWay)).toHaveLength(1);
    const g = roadPaintGeom(af);
    const bLines = [...g.centerLines, ...g.edgeLines].filter((r) => r.every((p) => Math.abs(p.x - 50) <= GROUND.road.widthM / 2));
    expect(bLines).toHaveLength(3);
    for (const r of bLines) expect(Math.min(...r.map((p) => p.y))).toBeGreaterThan(2);
  });

  it('flags legs after the first two when every road ends at the node', () => {
    const af = field(road(1, [50, 50], [100, 50]), road(2, [50, 50], [50, 100]), road(3, [50, 50], [0, 50]), road(4, [50, 50], [50, 0]));
    const j = roadJunctions(af)[0];
    expect(j.legs).toHaveLength(4);
    expect(j.legs.map((l) => l.giveWay)).toEqual([false, false, true, true]);
    expect(roadPaintGeom(af).giveWays).toHaveLength(2);
  });

  it('makes one kerb and no give way at a two road bend', () => {
    const af = field(road(1, [0, 0], [50, 0]), road(2, [50, 0], [50, 50]));
    const j = roadJunctions(af)[0];
    expect(j.kerbLines).toHaveLength(1);
    expect(j.legs.some((l) => l.giveWay)).toBe(false);
  });

  it('survives degenerate roads without NaN', () => {
    const af = field(road(1, [5, 5]), road(2, [10, 10], [10, 10]), road(3, [0, 0], [80, 0]));
    const g = roadPaintGeom(af);
    const all = [...g.surfaces, ...g.edgeLines, ...g.centerLines, ...g.fills, ...g.kerbLines, ...g.zebras].flat();
    expect(all.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    expect(g.arrows.every((a) => Number.isFinite(a.x) && Number.isFinite(a.y))).toBe(true);
  });
});
