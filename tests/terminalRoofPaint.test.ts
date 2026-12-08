import { describe, expect, it } from 'vitest';
import { paintSchema } from '../src/data/schemas/airfield';
import paintJson from '../src/data/paint.json';
import { paintRoof, roofEdges } from '../src/render/markings/terminalRoof';
import { PAINT } from '../src/data/index';
import type { Apron } from '../src/shared/airfield';
import { ensureCells, newGrid, cellIndex, cornerWorld } from '../src/shared/terminalOps';

function grid4x3() {
  const g = newGrid(1, 100, 200, 90);
  ensureCells(g, 0, 0, 3, 2);
  for (let cy = 0; cy < 3; cy++) for (let cx = 0; cx < 4; cx++) g.floor[cellIndex(g, cx, cy)] = 1;
  return g;
}

describe('roofEdges', () => {
  it('counts the perimeter cells', () => {
    const edges = roofEdges(grid4x3(), () => false);
    expect(edges.count).toBe(2 * (4 + 3));
    expect(edges.airside.some((v) => v === 1)).toBe(false);
  });

  it('marks only the side an apron touches as airside', () => {
    const g = grid4x3();
    const a = cornerWorld(g, -0.1, -5);
    const b = cornerWorld(g, -0.1, 5);
    const c = cornerWorld(g, -3, 5);
    const d = cornerWorld(g, -3, -5);
    const apron = [a, b, c, d];
    const inside = (x: number, y: number): boolean => {
      let hit = false;
      for (let i = 0, j = apron.length - 1; i < apron.length; j = i++) {
        const p = apron[i];
        const q = apron[j];
        if (p.y > y !== q.y > y && x < ((q.x - p.x) * (y - p.y)) / (q.y - p.y) + p.x) hit = !hit;
      }
      return hit;
    };
    const edges = roofEdges(g, inside);
    let air = 0;
    for (let n = 0; n < edges.count; n++) {
      if (edges.airside[n] !== 1) continue;
      air++;
      expect(edges.side[n]).toBe(3);
      expect(edges.cx[n]).toBe(0);
    }
    expect(air).toBe(3);
  });
});

describe('paint.json', () => {
  it('parses with paintSchema', () => {
    expect(paintSchema.parse(paintJson).terminalRoof.maxScale).toBe(1);
  });
});

describe('paintRoof', () => {
  const R = PAINT.terminalRoof;
  const record = (g: ReturnType<typeof grid4x3>, aprons: Apron[]) => {
    const calls: { style: string; x: number; y: number; w: number; h: number }[] = [];
    const ctx = {
      fillStyle: '',
      fillRect(x: number, y: number, w: number, h: number) {
        calls.push({ style: this.fillStyle, x, y, w, h });
      },
    };
    paintRoof(ctx as unknown as CanvasRenderingContext2D, g, aprons, 0, 0, 3, 2);
    return calls;
  };
  const westApron = (g: ReturnType<typeof grid4x3>): Apron => ({
    id: 1,
    cost: 0,
    polygon: [cornerWorld(g, -0.1, -5), cornerWorld(g, -0.1, 5), cornerWorld(g, -3, 5), cornerWorld(g, -3, -5)],
    surface: 'concrete',
  }) as Apron;

  it('draws only roof colors, edge strips before band strips', () => {
    const g = grid4x3();
    const calls = record(g, [westApron(g)]);
    const allowed = new Set([R.fill, R.edge, R.band, R.skylight]);
    expect(calls.every((c) => allowed.has(c.style))).toBe(true);
    const lastEdge = calls.map((c) => c.style).lastIndexOf(R.edge);
    const firstBand = calls.findIndex((c) => c.style === R.band);
    expect(firstBand).toBeGreaterThan(lastEdge);
    expect(calls.filter((c) => c.style === R.band)).toHaveLength(3);
  });

  it('draws no band without an apron', () => {
    expect(record(grid4x3(), []).some((c) => c.style === R.band)).toBe(false);
  });

  it('puts skylights only on the middle row of each period and over filled cells', () => {
    const g = newGrid(2, 0, 0, 90);
    ensureCells(g, 0, 0, 7, 6);
    for (let cy = 0; cy < 7; cy++) for (let cx = 0; cx < 8; cx++) if (cx < 4 || cy !== 3) g.floor[cellIndex(g, cx, cy)] = 1;
    const calls: { style: string; x: number; y: number; w: number }[] = [];
    const ctx = {
      fillStyle: '',
      fillRect(x: number, y: number, w: number) {
        calls.push({ style: this.fillStyle, x, y, w });
      },
    };
    paintRoof(ctx as unknown as CanvasRenderingContext2D, g, [], 0, 0, 7, 6);
    const sky = calls.filter((c) => c.style === R.skylight);
    const mid = Math.floor(R.skylightRowEveryCells / 2);
    expect(sky.length).toBeGreaterThan(0);
    for (const c of sky) {
      const row = Math.floor(c.y / 2);
      expect(row % R.skylightRowEveryCells).toBe(mid);
      expect(c.x + c.w).toBeLessThanOrEqual(4 * 2 + 1e-6);
    }
  });
});
