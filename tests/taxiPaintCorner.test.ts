import { describe, expect, it } from 'vitest';
import type { AirfieldPayload } from '@shared/airfield';
import type { Pt } from '@shared/geom';
import { AIRFIELD } from '@data/index';
import { buildPlan } from '@render/markings/taxiPlan';
import { roundCorners, TAXI_BEND_STEP_M } from '@shared/pavement/fillet';
import { taxiBendRadius } from '@shared/standFork';
import { ownedSim, run } from './helpers';

type Command = Parameters<typeof run>[1];

function build(cmds: Command[]): AirfieldPayload {
  const sim = ownedSim();
  const errors: string[] = [];
  for (const c of cmds) errors.push(...run(sim, c));
  if (errors.length > 0) throw new Error(`build failed: ${errors.join(', ')}`);
  return sim.airfield.data;
}

const taxiway = (points: Pt[], code: 'A' | 'C'): Command => ({ type: 'buildTaxiway', points, code, kind: 'taxiway', surface: 'asphalt', tier: 2 });

/** Radius of the circle through the first, middle and last point of an arc. */
function circumradius(pts: readonly Pt[]): number {
  const a = pts[0];
  const b = pts[Math.floor(pts.length / 2)];
  const c = pts[pts.length - 1];
  const ab = Math.hypot(b.x - a.x, b.y - a.y);
  const bc = Math.hypot(c.x - b.x, c.y - b.y);
  const ca = Math.hypot(a.x - c.x, a.y - c.y);
  const area2 = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return (ab * bc * ca) / (2 * area2);
}

describe('painted taxiway corners', () => {
  it('a bent code C taxiway is painted on the line the network rounds', () => {
    const af = build([taxiway([{ x: 3000, y: 5200 }, { x: 3200, y: 5200 }, { x: 3300, y: 5400 }], 'C')]);
    const plan = buildPlan(af);
    expect(af.taxiways.length).toBeGreaterThan(0);
    for (const t of af.taxiways) {
      const expected = roundCorners(t.points, taxiBendRadius(t.code, t.widthM), TAXI_BEND_STEP_M);
      const got = plan.smooth.get(t.id) ?? [];
      expect(got.length).toBe(expected.length);
      got.forEach((p, i) => expect(Math.hypot(p.x - expected[i].x, p.y - expected[i].y)).toBeLessThan(0.01));
    }
  });

  it('a bend between a code C and a code A taxiway is painted on the smaller code radius', () => {
    const af = build([taxiway([{ x: 3000, y: 5200 }, { x: 3200, y: 5200 }], 'C'), taxiway([{ x: 3200, y: 5200 }, { x: 3200, y: 5400 }], 'A')]);
    const plan = buildPlan(af);
    const node = { x: 3200, y: 5200 };
    const arcs = plan.centerlines.filter((l) => l.pts.length >= 4 && l.pts.every((p) => Math.hypot(p.x - node.x, p.y - node.y) < AIRFIELD.codes.C.turnRadiusM * 2));
    expect(arcs.length).toBe(1);
    expect(Math.abs(circumradius(arcs[0].pts) - AIRFIELD.codes.A.turnRadiusM)).toBeLessThan(0.05);
  });
});
