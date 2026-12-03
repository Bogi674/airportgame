import { describe, expect, it } from 'vitest';
import { STAND_SIZES } from '@data/index';
import { ACCEPT_COMMERCIAL, type Stand } from '@shared/airfield';
import { roundApronPt } from '@shared/apronPricing';
import { standSlot } from '@shared/standGeom';
import { headingVec, standRoadAnchors } from '@shared/roadGraph';
import { migrate, SAVE_VERSION, type SaveData } from '@sim/save/migrations';

function stand(id: number, type: Stand['type'], x: number, y: number): Stand {
  return { id, cost: 0, number: String(id), x, y, headingDeg: 0, type, size: 'medium', code: 'C', surface: 'concrete', pushback: 'auto', accepts: ACCEPT_COMMERCIAL };
}

function v50(stands: Stand[], roads: { id: number; cost: number; points: { x: number; y: number }[] }[]): SaveData {
  return { version: 50, airfield: { stands, roads } } as unknown as SaveData;
}

type Migrated = { airfield: { roads: { points: { x: number; y: number }[] }[] } };

describe('save 51 road ends', () => {
  it('a road end on the old strip connection moves to the new one', () => {
    const s = stand(1, 'contact', 0, 0);
    const slot = standSlot(s.size)!;
    const f = headingVec(s.headingDeg);
    const old = { x: s.x + f.x * (slot.far + 6), y: s.y + f.y * (slot.far + 6) };
    const far = { x: old.x + 80, y: old.y };
    const out = migrate(v50([s], [{ id: 1, cost: 0, points: [old, far] }])) as unknown as Migrated;
    const conn = standRoadAnchors(s)!.conn;
    const end = out.airfield.roads[0]!.points[0]!;
    expect(out.airfield.roads[0]!.points[1]).toEqual(far);
    expect(Math.abs(end.x - roundApronPt(conn.x))).toBeLessThan(1e-6);
    expect(Math.abs(end.y - roundApronPt(conn.y))).toBeLessThan(1e-6);
    expect(Math.hypot(end.x - conn.x, end.y - conn.y)).toBeLessThanOrEqual(0.5);
    expect((migrate(v50([s], [])) as SaveData).version).toBe(SAVE_VERSION);
  });

  it('a road end 5 m from the old anchor is untouched', () => {
    const s = stand(1, 'contact', 0, 0);
    const slot = standSlot(s.size)!;
    const near = { x: 5, y: slot.far + 6 };
    const out = migrate(v50([s], [{ id: 1, cost: 0, points: [near, { x: 90, y: 90 }] }])) as unknown as Migrated;
    expect(out.airfield.roads[0]!.points[0]).toEqual(near);
  });

  it('a plain stand road end at far + 3.5 moves to far + 4', () => {
    const s = stand(2, 'remote', 0, 0);
    const slot = standSlot(s.size)!;
    const f = headingVec(s.headingDeg);
    const old = { x: s.x + f.x * (slot.far + 3.5), y: s.y + f.y * (slot.far + 3.5) };
    const out = migrate(v50([s], [{ id: 1, cost: 0, points: [{ x: 90, y: 90 }, old] }])) as unknown as Migrated;
    const conn = standRoadAnchors(s)!.conn;
    const end = out.airfield.roads[0]!.points[1]!;
    expect(Math.abs(end.x - roundApronPt(conn.x))).toBeLessThan(1e-6);
    expect(Math.abs(end.y - roundApronPt(conn.y))).toBeLessThan(1e-6);
  });

  it('strip side ends move to the new strip ends and a point 1.5 m or more away stays', () => {
    const s = stand(3, 'contact', 0, 0);
    const slot = standSlot(s.size)!;
    const f = headingVec(s.headingDeg);
    const r = { x: -f.y, y: f.x };
    const hw = STAND_SIZES[s.size].widthM / 2;
    const oldEnd = (side: number) => ({ x: f.x * (slot.far + 6) + r.x * hw * side, y: f.y * (slot.far + 6) + r.y * hw * side });
    const away = { x: oldEnd(1).x + 1.6, y: oldEnd(1).y };
    const out = migrate(v50([s], [
      { id: 1, cost: 0, points: [oldEnd(-1), { x: 90, y: 90 }] },
      { id: 2, cost: 0, points: [oldEnd(1), { x: 90, y: 90 }] },
      { id: 3, cost: 0, points: [away, { x: 90, y: 90 }] },
    ])) as unknown as Migrated;
    const ends = standRoadAnchors(s)!.ends!;
    for (const [road, end] of [[0, ends[0]], [1, ends[1]]] as const) {
      const p = out.airfield.roads[road]!.points[0]!;
      expect(Math.abs(p.x - roundApronPt(end.x))).toBeLessThan(1e-6);
      expect(Math.abs(p.y - roundApronPt(end.y))).toBeLessThan(1e-6);
    }
    expect(out.airfield.roads[2]!.points[0]).toEqual(away);
  });
});
