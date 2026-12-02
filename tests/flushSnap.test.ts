import { describe, expect, it } from 'vitest';
import type { AirfieldPayload } from '../src/shared/airfield';
import { flushLines, flushSnap, nearestLineHeading, terminalOutline } from '../src/shared/flushSnap';
import { standBox } from '../src/shared/clearance';
import { standSlot } from '../src/shared/standGeom';
import { newGrid, originFor, cornerWorld } from '../src/shared/terminalOps';

const U = { x: 1, y: 0 };
const V = { x: 0, y: 1 };

function emptyAirfield(): AirfieldPayload {
  return { version: 1, runways: [], taxiways: [], aprons: [], stands: [] } as unknown as AirfieldPayload;
}

describe('flush snap (owner, 2026-12-02)', () => {
  it('pulls each axis onto a parallel line within reach', () => {
    const lines = [
      { a: { x: 10, y: -50 }, b: { x: 10, y: 50 } },
      { a: { x: -50, y: 20.7 }, b: { x: 50, y: 20.7 } },
    ];
    const f = flushSnap({ x: 11.2, y: 19 }, U, V, lines, 3);
    expect(f.onU && f.onV).toBe(true);
    expect(f.p.x).toBeCloseTo(10, 9);
    expect(f.p.y).toBeCloseTo(20.7, 9);
  });

  it('ignores lines out of reach, past their ends or not parallel to an axis', () => {
    const lines = [
      { a: { x: 20, y: -50 }, b: { x: 20, y: 50 } },
      { a: { x: 0, y: 100 }, b: { x: 0, y: 200 } },
      { a: { x: -10, y: -10 }, b: { x: 10, y: 10 } },
    ];
    const f = flushSnap({ x: 1, y: 1 }, U, V, lines, 3);
    expect(f.onU || f.onV).toBe(false);
    expect(f.p).toEqual({ x: 1, y: 1 });
  });

  it('turns the nearest line heading by quarter turns toward the preferred one', () => {
    const lines = [{ a: { x: 0, y: 0 }, b: { x: 100, y: 0 } }];
    expect(nearestLineHeading({ x: 50, y: 1 }, lines, 3, 0)).toBe(0);
    expect(nearestLineHeading({ x: 50, y: 1 }, lines, 3, 80)).toBe(90);
    expect(nearestLineHeading({ x: 50, y: 10 }, lines, 3, 0)).toBeNull();
  });

  it('outlines a building as its outer wall runs', () => {
    const o = originFor(0, 0, 0);
    const g = newGrid(1, o.ox, o.oy, 0);
    // An L of floor: a 5 by 3 block with its top right cell missing.
    g.x0 = 40;
    g.y0 = 40;
    g.w = 5;
    g.h = 3;
    g.floor = new Uint8Array(15).fill(1);
    g.floor[4] = 0;
    const lines = terminalOutline(g);
    expect(lines.length).toBe(6);
    g.floor[4] = 1;
    const rect = terminalOutline(g);
    // A plain rectangle gives four runs whose corners are the building corners.
    expect(rect.length).toBe(4);
    const xs = rect.flatMap((l) => [l.a.x, l.b.x]);
    expect(Math.min(...xs)).toBeCloseTo(cornerWorld(g, 40, 40).x, 9);
  });

  it('lets a terminal corner sit flush on the tail edge of a stand', () => {
    const af = emptyAirfield();
    af.stands.push({ id: 1, x: 0, y: 0, headingDeg: 0, size: 'medium' } as never);
    const slot = standSlot('medium');
    expect(slot).not.toBeNull();
    const box = standBox(af.stands[0], slot!);
    const ys = box.map((p) => p.y);
    const nose = Math.min(...ys);
    const lines = flushLines(af, [], { stands: true });
    // A corner placed 1.3 m off the stand nose edge snaps onto it, whatever the 2 m grid says.
    const f = flushSnap({ x: 0, y: nose - 1.3 }, U, V, lines, 3);
    expect(f.onV).toBe(true);
    expect(f.p.y).toBeCloseTo(nose, 9);
  });
});

describe('save migration to version 48 (owner, 2026-12-02)', () => {
  it('shifts a building by under a cell so its corners land on the nearest square grid', async () => {
    const { ownedSim, buildTestAirport, buildTestTerminal } = await import('./helpers');
    const { migrate } = await import('../src/sim/save/migrations');
    const { alignedOrigin } = await import('../src/shared/constructionGrid');
    const { gridAxes, cornerWorld } = await import('../src/shared/terminalOps');
    const sim = ownedSim();
    buildTestAirport(sim);
    buildTestTerminal(sim);
    const data = JSON.parse(JSON.stringify(sim.serialize())) as { version: number; airfield: { runways: never[]; taxiways: never[] }; business: { grids: { ox: number; oy: number; headingDeg: number; w: number; h: number; x0: number; y0: number }[] } };
    expect(data.business.grids.length).toBeGreaterThan(0);
    const g = data.business.grids[0]!;
    g.ox += 0.7;
    g.oy -= 0.4;
    const before = { ox: g.ox, oy: g.oy };
    data.version = 47;
    const migrated = migrate(data) as unknown as typeof data;
    const m = migrated.business.grids[0]!;
    const ax = gridAxes(m.headingDeg);
    const field = { runways: migrated.airfield.runways, taxiways: migrated.airfield.taxiways, version: -1 };
    const moved = Math.hypot(m.ox - before.ox, m.oy - before.oy);
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThanOrEqual(Math.SQRT2 + 1e-9);
    const center = cornerWorld(m, m.x0 + m.w / 2, m.y0 + m.h / 2);
    const again = alignedOrigin(field, m.ox, m.oy, ax.ux, ax.uy, center);
    if (again) expect(Math.hypot(again.x - m.ox, again.y - m.oy)).toBeLessThan(1e-6);
  });

  it('leaves a building with a baggage bay in place', async () => {
    const { ownedSim, buildTestAirport, buildBaggageTerminal, connectBays } = await import('./helpers');
    const { migrate } = await import('../src/sim/save/migrations');
    const sim = ownedSim();
    buildTestAirport(sim);
    expect(buildBaggageTerminal(sim)).toEqual([]);
    connectBays(sim);
    const data = JSON.parse(JSON.stringify(sim.serialize())) as { version: number; baggage: { nodes: { kind: string; building: number }[] }; business: { grids: { id: number; building?: number; ox: number; oy: number }[] } };
    const bay = data.baggage.nodes.find((n) => n.kind === 'bay');
    expect(bay).toBeDefined();
    const g = data.business.grids.find((x) => (x.building ?? x.id) === bay!.building)!;
    g.ox += 0.7;
    const before = g.ox;
    data.version = 47;
    const migrated = migrate(data) as unknown as typeof data;
    const m = migrated.business.grids.find((x) => (x.building ?? x.id) === bay!.building)!;
    expect(m.ox).toBe(before);
  });
});
