import { describe, expect, it } from 'vitest';
import { AIRFIELD, PAINT } from '@data/index';
import type { Runway } from '@shared/airfield';
import { edgeLightPoints, runwayLightPoints } from '@render/markings/airfieldPaint';
import { planFor } from '@render/markings/taxiPlan';
import { ownedSim, run } from './helpers';

/** Edge lights are baked dots in meters: runway dots every 60 m per side, taxiway dots every 30 m or 15 m on bends (R6-12). */

const runway: Runway = {
  id: 1,
  cost: 0,
  x1: 0,
  y1: 0,
  x2: 3000,
  y2: 0,
  headingDeg: 90,
  lengthM: 3000,
  widthM: 45,
  shoulderM: 0,
  code: 'F',
  approach: 'precision',
  surface: 'asphalt',
  pcr: 0,
  condition: 100,
  nameA: '09',
  nameB: '27',
};

describe('runway edge lights', () => {
  const pts = runwayLightPoints(runway);
  const off = runway.widthM / 2 - PAINT.lights.runway.stripeInsetM + PAINT.lights.runway.outsideStripeM;

  it('place one light per side every 60 m from the threshold', () => {
    const north = pts.filter((p) => p.y < 0);
    const south = pts.filter((p) => p.y > 0);
    expect(north).toHaveLength(51);
    expect(south).toHaveLength(51);
    expect(north.map((p) => p.x)).toEqual(Array.from({ length: 51 }, (_, k) => k * 60));
  });

  it('sit outside the edge stripe on both sides', () => {
    expect(off).toBeCloseTo(23.4, 9);
    for (const p of pts) expect(Math.abs(p.y)).toBeCloseTo(off, 9);
  });
});

describe('taxiway edge lights', () => {
  it('sit just past the outer edge of the shoulder on both sides', () => {
    const sim = ownedSim();
    const errors = run(sim, { type: 'buildTaxiway', points: [{ x: 3000, y: 5190 }, { x: 5000, y: 5190 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
    expect(errors).toEqual([]);
    const code = AIRFIELD.codes.C;
    const outer = code.taxiwayWidthM / 2 + code.taxiwayShoulderM + PAINT.lights.taxiway.outsetFromShoulderM;
    const dots = planFor(sim.airfield.data).lights.flatMap((l) => l.pts);
    expect(dots.length).toBeGreaterThan(0);
    for (const p of dots) expect(Math.abs(Math.abs(p.y - 5190) - outer)).toBeLessThan(1e-6);
    expect(dots.some((p) => p.y > 5190)).toBe(true);
    expect(dots.some((p) => p.y < 5190)).toBe(true);
  });

  it('place a dot every 30 m on a straight leg', () => {
    const dots = edgeLightPoints([
      { x: 0, y: 0 },
      { x: 300, y: 0 },
    ]);
    expect(dots).toHaveLength(11);
    expect(dots.map((p) => p.x)).toEqual(Array.from({ length: 11 }, (_, k) => k * 30));
  });

  it('place a dot every 15 m on a bend', () => {
    const r = 100;
    const arc = Array.from({ length: 11 }, (_, k) => {
      const a = (k * Math.PI) / 20;
      return { x: r * Math.cos(a), y: r * Math.sin(a) };
    });
    expect(edgeLightPoints(arc)).toHaveLength(11);
  });
});
