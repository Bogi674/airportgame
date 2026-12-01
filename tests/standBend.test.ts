import { describe, expect, it } from 'vitest';
import { AIRFIELD } from '@data/index';
import { ACCEPT_COMMERCIAL, type Stand, type StandSize } from '@shared/airfield';
import type { Pt } from '@shared/geom';
import { standFork, taxiLane, taxiLanes } from '@shared/standFork';
import { EdgeKind, TaxiNetwork } from '@sim/airfield/network';
import { ownedSim, run } from './helpers';

/** Code C lane east along y = 5200, then a right turn south at x = 4000: a bend of radius R around (4000 - R, 5200 + R). */
const R = AIRFIELD.codes.C.turnRadiusM;
const RAW: Pt[] = [{ x: 3400, y: 5200 }, { x: 4000, y: 5200 }, { x: 4000, y: 5800 }];
const stand = (x: number, y: number, headingDeg: number, size: StandSize = 'medium'): Stand => ({ id: 1, cost: 0, number: '1', x, y, headingDeg, type: 'contact', size, code: 'C', surface: 'concrete', pushback: 'auto', accepts: ACCEPT_COMMERCIAL });

function distToLine(p: Pt, pts: readonly Pt[]): number {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - pts[i - 1].x;
    const dy = pts[i].y - pts[i - 1].y;
    const t = Math.max(0, Math.min(1, ((p.x - pts[i - 1].x) * dx + (p.y - pts[i - 1].y) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(p.x - pts[i - 1].x - dx * t, p.y - pts[i - 1].y - dy * t));
  }
  return best;
}

const dirOf = (a: Pt, b: Pt): Pt => {
  const l = Math.hypot(b.x - a.x, b.y - a.y);
  return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
};

describe('stand lead in on a taxiway bend (PL1)', () => {
  const lane = taxiLane(RAW, R);
  // Outer side of the bend (north east of the corner) and inner side (south west), both with the axis through the arc.
  const cases = [
    { name: 'outer side', s: stand(3990, 5090, 0) },
    { name: 'inner side', s: stand(3990, 5330, 180) },
  ];
  for (const { name, s } of cases) {
    it(`${name}: both fork arcs meet the curve tangentially and start along the stand axis`, () => {
      const f = standFork(s, [lane]);
      expect(f?.bend).toBe(true);
      if (!f) return;
      for (let side = 0; side < 2; side++) {
        const arc = f.arcs[side];
        const end = arc[arc.length - 1];
        expect(distToLine(end, lane.pts)).toBeLessThan(0.05);
        const tail = dirOf(arc[arc.length - 2], end);
        expect(tail.x * f.away[side].x + tail.y * f.away[side].y).toBeGreaterThan(0.995);
        const head = dirOf(arc[0], arc[1]);
        expect(head.x * -f.axis.x + head.y * -f.axis.y).toBeGreaterThan(0.995);
        expect(Math.hypot(arc[0].x - f.fork.x, arc[0].y - f.fork.y)).toBeLessThan(1e-6);
      }
    });
  }

  it('a straight join is byte identical to the plain polyline fork', () => {
    const straight = [{ x: -500, y: 0 }, { x: 500, y: 0 }];
    const s = stand(0, -120, 0);
    const a = standFork(s, [{ pts: straight }]);
    const b = standFork(s, [taxiLane(straight, R)]);
    expect(b).toEqual(a);
    expect(a?.bend).toBe(false);
  });

  it('a join on the straight part of a lane that bends elsewhere is not a bend fork', () => {
    const f = standFork(stand(3700, 5090, 0), [lane]);
    expect(f?.bend).toBe(false);
  });
});

/** Starts exactly on the bend vertex, 7.5 m from the rounded curve (R of code C), so only the vertex joins it. */
const BRANCH: Pt[] = [{ x: 4000, y: 5200 }, { x: 4300, y: 5200 }];

function scene(opts: { standX?: number; extend?: boolean } = {}) {
  const sim = ownedSim();
  const errors: string[] = [];
  const go = (...c: Parameters<typeof run>[1][]): void => {
    errors.push(...run(sim, ...c));
  };
  go({ type: 'buildRunway', x: 3000, y: 5000, headingDeg: 90, lengthM: 2600, code: 'C', approach: 'precision', surface: 'asphalt', tier: 2 });
  go({ type: 'buildTaxiway', points: RAW, code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
  go({ type: 'buildApron', polygon: [{ x: 3550, y: 5040 }, { x: 4050, y: 5040 }, { x: 4050, y: 5150 }, { x: 3550, y: 5150 }], surface: 'concrete', tier: 2 });
  go({ type: 'buildStands', x: opts.standX ?? 3990, y: 5090, headingDeg: 0, count: 1, spacingM: 45, standType: 'remote', size: 'medium' });
  // An airfield edit after the build makes the airfield rebuild its network from the stored state.
  if (opts.extend) go({ type: 'buildTaxiway', points: [{ x: 4000, y: 5800 }, { x: 4000, y: 5900 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
  expect(errors).toEqual([]);
  return sim;
}

const nodeNear = (net: TaxiNetwork, p: Pt): number => {
  let best = -1;
  let bestD = Infinity;
  for (let n = 0; n < net.nodeCount; n++) {
    const d = Math.hypot(net.nodeX[n] - p.x, net.nodeY[n] - p.y);
    if (d < bestD) {
      bestD = d;
      best = n;
    }
  }
  return best;
};

describe('stand lead in on a bend in the taxi network (PL1)', () => {
  it('the stand has a lead in and fork arcs whose ends lie on the rounded taxiway curve', () => {
    const sim = scene();
    const af = sim.airfield.data;
    expect(af.stands).toHaveLength(1);
    const net = TaxiNetwork.build(af, 1);
    const curve = taxiLane(af.taxiways[0].points, R).pts;
    let forkEdges = 0;
    for (let e = 0; e < net.edgeCount; e++) {
      if (net.edgeKind[e] !== EdgeKind.StandFork) continue;
      forkEdges++;
      // One end of the edge joins the taxiway, the other is the fork point on the stand axis.
      const gap = [net.edgeFrom[e], net.edgeTo[e]].map((n) => distToLine({ x: net.nodeX[n], y: net.nodeY[n] }, curve));
      expect(Math.min(...gap)).toBeLessThan(0.1);
    }
    expect(forkEdges).toBe(2);
  });

  it('a branch ending beside the bend vertex keeps its join: the fork falls back and a route exists', () => {
    // The build command snaps and splits such a branch, so it is added to a copy of the airfield directly.
    const af = structuredClone(scene().airfield.data);
    af.taxiways.push({ ...af.taxiways[0], id: 99, points: BRANCH.map((p) => ({ ...p })) });
    const lanes = taxiLanes(af.taxiways, af.stands);
    expect(standFork(af.stands[0], lanes)?.bend).toBe(false);
    const net = TaxiNetwork.build(af, 1);
    const edges = new Int32Array(64);
    const dirs = new Int8Array(64);
    const branchEnd = nodeNear(net, BRANCH[1]);
    expect(net.route(net.standNode[0], branchEnd, 'C', 40, 0b11111, edges, dirs, 64)).toBeGreaterThan(0);
  });

  it('a lane with no bend fork builds the same graph wherever the stand joins its straight part', () => {
    const a = TaxiNetwork.build(scene({ standX: 3600 }).airfield.data, 1);
    const b = TaxiNetwork.build(scene({ standX: 3700 }).airfield.data, 1);
    expect(a.nodeCount).toBe(b.nodeCount);
    expect(a.edgeCount).toBe(b.edgeCount);
  });

  it('2000 ticks twice from one seed give equal hashes, with an airfield edit after the build', () => {
    const a = scene({ extend: true });
    const b = scene({ extend: true });
    for (let i = 0; i < 2000; i++) {
      a.step();
      b.step();
    }
    expect(a.stateHash()).toBe(b.stateHash());
  });
});
