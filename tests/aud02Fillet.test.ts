import { describe, expect, it } from 'vitest';
import type { Pt } from '@shared/geom';
import { arcPoints, fillet, roundCorners } from '@shared/pavement/fillet';
import { buildPavement, type PaveGraph } from '@shared/pavement/pavement';
import { standFork } from '@shared/standFork';
import { PI } from '@shared/trig';

const DEG = PI / 180;

function assertAllFinitePts(pts: readonly Pt[]): void {
  for (const p of pts) {
    expect(Number.isFinite(p.x)).toBe(true);
    expect(Number.isFinite(p.y)).toBe(true);
  }
}

describe('AUD-02 fillet divide-by-zero guards', () => {
  it('fillet() returns null for near-0, near-180, and 360 degree arm separations', () => {
    for (const deg of [0, 0.001, 180, 179.999, 360]) {
      const f = fillet(100, 200, 0, deg * DEG, 0, 15);
      expect(f).toBeNull();
    }
    expect(fillet(0, 0, 0, PI / 2, 0, Number.NaN)).toBeNull();
    expect(fillet(0, 0, 0, PI / 2, Number.POSITIVE_INFINITY, 15)).toBeNull();
  });

  it('roundCorners() handles acute, collinear, and 180-degree polylines with all finite points', () => {
    const collinear = roundCorners(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 200, y: 0 },
      ],
      15,
      1,
    );
    assertAllFinitePts(collinear);
    expect(collinear.length).toBeGreaterThanOrEqual(3);

    const backtrack = roundCorners(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 0, y: 0 },
      ],
      15,
      1,
    );
    assertAllFinitePts(backtrack);
    expect(backtrack.length).toBeGreaterThanOrEqual(3);

    const nearZero = roundCorners(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 0, y: 1e-4 },
      ],
      15,
      1,
    );
    assertAllFinitePts(nearZero);
    expect(nearZero.length).toBeGreaterThanOrEqual(3);

    const acute = roundCorners(
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 5, y: 5 },
      ],
      15,
      1,
    );
    assertAllFinitePts(acute);
    expect(acute.length).toBeGreaterThanOrEqual(3);
  });

  it('arcPoints() handles non-positive or non-finite radius and sweep cleanly', () => {
    for (const bad of [
      arcPoints(10, 20, 0, 0, PI / 2, 1),
      arcPoints(10, 20, -5, 0, PI / 2, 1),
      arcPoints(10, 20, Number.NaN, 0, PI / 2, 1),
      arcPoints(10, 20, 10, 0, Number.NaN, 1),
    ]) {
      expect(bad).toEqual([{ x: 10, y: 20 }]);
      assertAllFinitePts(bad);
    }
  });

  it('buildPavement() produces finite coordinates on near-180 junctions and acute corners', () => {
    const graph: PaveGraph = {
      nodes: [
        { id: 1, x: 0, y: 0 },
        { id: 2, x: 200, y: 0 },
        { id: 3, x: 400, y: 0.001 },
        { id: 4, x: 200.001, y: 200 },
      ],
      edges: [
        { id: 1, a: 1, b: 2, hw: 11.5, code: 'C', surface: 'asphalt', kind: 'taxiway', closed: false, name: 'A' },
        { id: 2, a: 2, b: 3, hw: 11.5, code: 'C', surface: 'asphalt', kind: 'taxiway', closed: false, name: 'A' },
        { id: 3, a: 2, b: 4, hw: 11.5, code: 'C', surface: 'asphalt', kind: 'taxiway', closed: false, name: 'B' },
      ],
    };
    const geom = buildPavement(graph);
    for (const layer of geom.fills) {
      for (const poly of layer.polys) {
        for (const ring of poly) assertAllFinitePts(ring);
      }
    }
    for (const cl of geom.centerlines) assertAllFinitePts(cl.pts);
    for (const el of geom.edgeLines) assertAllFinitePts(el.pts);

    const acuteGraph: PaveGraph = {
      nodes: [
        { id: 1, x: 0, y: 0 },
        { id: 2, x: 200, y: 0 },
        { id: 3, x: 0, y: 0.001 },
      ],
      edges: [
        { id: 1, a: 1, b: 2, hw: 11.5, code: 'C', surface: 'asphalt', kind: 'taxiway', closed: false, name: 'A' },
        { id: 2, a: 2, b: 3, hw: 11.5, code: 'C', surface: 'asphalt', kind: 'taxiway', closed: false, name: 'B' },
      ],
    };
    const acuteGeom = buildPavement(acuteGraph);
    expect(acuteGeom.nodes.get(2)?.kind).toBe('corner');
    expect(acuteGeom.nodes.get(2)?.fillets).toEqual([]);
    for (const layer of acuteGeom.fills) {
      for (const poly of layer.polys) {
        for (const ring of poly) assertAllFinitePts(ring);
      }
    }
    for (const cl of acuteGeom.centerlines) assertAllFinitePts(cl.pts);
  });

  it('standFork() produces finite coordinates when stand axis is near-parallel to taxilane', () => {
    const lane = {
      pts: [
        { x: -200, y: 0 },
        { x: 200, y: 0 },
      ],
    };
    const fork = standFork({ x: 0, y: -0.001, headingDeg: 89.9995, size: 'medium' }, [lane]);
    expect(fork).not.toBeNull();
    if (!fork) return;
    expect(Number.isFinite(fork.hit.x)).toBe(true);
    expect(Number.isFinite(fork.hit.y)).toBe(true);
    expect(Number.isFinite(fork.fork.x)).toBe(true);
    expect(Number.isFinite(fork.fork.y)).toBe(true);
    assertAllFinitePts(fork.arcs[0]);
    assertAllFinitePts(fork.arcs[1]);
  });
});
