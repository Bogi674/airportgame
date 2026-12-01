import { describe, expect, it } from 'vitest';
import { WALL, ZONE, type TerminalGrid } from '@shared/business';
import { OPENING_IDS, OPENING_WALL } from '@shared/openings';
import { cellIndex, hEdgeIndex, vEdgeIndex, type TerminalEdit } from '@shared/terminalOps';
import { zoneAccess, zoneBreaches } from '@shared/terminalZones';
import { WALK_NODE, buildWalkGraph } from '@sim/terminal/walkGraph';
import { nearestNode, walkDistance } from '@sim/terminal/walkDistance';
import { buildTestAirport, buildTestTerminal, ownedSim, run } from './helpers';
import { grid, paint, wall } from './zoningGrid';

const DOOR_KINDS = [0, 1, 2];
const WINDOW_KINDS = [3, 4, 5];

/** Two 10 by 10 halves split at column 10 by a wall, with the edge at row 4 set to the byte of one opening kind. */
function split(kind: number, zones: [number, number]): TerminalGrid {
  const g = grid(20, 10);
  paint(g, 0, 0, 10, 10, zones[0]);
  paint(g, 10, 0, 20, 10, zones[1]);
  for (let y = 0; y < 10; y++) wall(g, false, 10, y, 1);
  g.vWall[vEdgeIndex(g, 10, 4)] = OPENING_WALL[kind]!;
  return g;
}

const reach = (g: TerminalGrid): number => {
  const wg = buildWalkGraph(g);
  return walkDistance(wg, nearestNode(wg, cellIndex(g, 5, 4)), nearestNode(wg, cellIndex(g, 15, 4)));
};

describe('opening walls walk, zone and room (T98)', { timeout: 60000 }, () => {
  it('connects both rooms through every door kind', () => {
    for (const kind of DOOR_KINDS) expect(Number.isFinite(reach(split(kind, [1, 1]))), OPENING_IDS[kind]).toBe(true);
  });

  it('keeps both rooms apart through every window kind', () => {
    for (const kind of WINDOW_KINDS) expect(reach(split(kind, [1, 1])), OPENING_IDS[kind]).toBe(Infinity);
  });

  it('reports the breach of a small door between public and secure like a medium door', () => {
    const breaches = (kind: number): number => {
      const g = split(kind, [1, ZONE.Secure]);
      return zoneBreaches(g, zoneAccess(g)).length;
    };
    expect(breaches(1)).toBeGreaterThan(0);
    expect(breaches(0)).toBe(breaches(1));
    expect(breaches(2)).toBe(breaches(1));
  });

  it('reports no breach for a window between public and secure', () => {
    const wallOnly = split(1, [1, ZONE.Secure]);
    wallOnly.vWall[vEdgeIndex(wallOnly, 10, 4)] = WALL.Wall;
    const baseline = zoneBreaches(wallOnly, zoneAccess(wallOnly)).length;
    for (const kind of WINDOW_KINDS) {
      const g = split(kind, [1, ZONE.Secure]);
      expect(zoneBreaches(g, zoneAccess(g)).length).toBe(baseline);
    }
  });

  it('gives a terminal whose only exterior door is large a curb door node', () => {
    const g = grid(10, 10);
    g.hWall[hEdgeIndex(g, 4, 10)] = WALL.DoorL;
    g.hWall[hEdgeIndex(g, 5, 10)] = WALL.DoorL;
    const wg = buildWalkGraph(g);
    let doors = 0;
    for (let n = 0; n < wg.nodeCount; n++) if (wg.nodeKind[n] === WALK_NODE.Door && wg.effective[wg.nodeCell[n]!] === ZONE.Public) doors++;
    expect(doors).toBeGreaterThan(0);
  });

  it('is deterministic over 2000 ticks with a small door and a large window placed', () => {
    const hashOf = (): number => {
      const sim = ownedSim('OPENW-0001');
      sim.cash = 50_000_000;
      buildTestAirport(sim);
      expect(buildTestTerminal(sim, { checkIn: 2, security: 1 })).toEqual([]);
      const g = sim.business.grids[0]!;
      const place = (kind: number, x: number): void => {
        const e: TerminalEdit = { op: 'opening', x0: x, y0: 40, x1: x + 1, y1: 40, variant: kind };
        expect(run(sim, { type: 'terminalBuild', building: g.id, ox: g.ox, oy: g.oy, headingDeg: g.headingDeg, edit: e })).toEqual([]);
      };
      place(0, 42);
      place(5, 46);
      for (let i = 0; i < 2000; i++) sim.step();
      return sim.stateHash();
    };
    expect(hashOf()).toBe(hashOf());
  });
});

