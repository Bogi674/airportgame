import { describe, expect, it } from 'vitest';
import { centeredBox, chipAboveCursor, chipAbovePoint, clampBox, FEEDBACK, traceStrip, WidthCache, type Box } from '../src/render/feedback';

const box = (): Box => ({ x: 0, y: 0, w: 0, h: 0 });

describe('WidthCache', () => {
  it('measures a string once', () => {
    let calls = 0;
    const cache = new WidthCache((text) => {
      calls++;
      return text.length * 7;
    });
    expect(cache.width('2,600 m')).toBe(49);
    expect(cache.width('2,600 m')).toBe(49);
    expect(cache.width('Small')).toBe(35);
    expect(calls).toBe(2);
  });

  it('starts over when it holds too many strings', () => {
    const cache = new WidthCache((text) => text.length);
    for (let i = 0; i < FEEDBACK.maxCachedTexts + 5; i++) cache.width(`label ${i}`);
    expect(cache.size).toBeLessThanOrEqual(FEEDBACK.maxCachedTexts);
  });
});

describe('box layout', () => {
  it('centers a box on a point', () => {
    expect(centeredBox(100, 50, 40, 20, box())).toEqual({ x: 80, y: 40, w: 40, h: 20 });
  });

  it('keeps a box inside the viewport', () => {
    const b = clampBox({ x: -30, y: 790, w: 100, h: 40 }, 1000, 800, 4);
    expect(b).toEqual({ x: 4, y: 756, w: 100, h: 40 });
  });

  it('puts the fit chip above and right of the cursor', () => {
    const b = chipAboveCursor(300, 300, 120, 26, 1440, 900, 16, box());
    expect(b).toEqual({ x: 316, y: 258, w: 120, h: 26 });
  });

  it('flips the fit chip left past the right edge and stays on screen at the top', () => {
    const b = chipAboveCursor(1400, 10, 120, 26, 1440, 900, 16, box());
    expect(b.x).toBe(1264);
    expect(b.y).toBe(FEEDBACK.marginPx);
  });

  it('centers the bulldoze chip above a point', () => {
    const b = chipAbovePoint(500, 400, 100, 26, 1440, 900, 8, box());
    expect(b).toEqual({ x: 450, y: 366, w: 100, h: 26 });
  });
});

describe('traceStrip', () => {
  const record = (): { ops: string[]; path: { moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; closePath(): void } } => {
    const ops: string[] = [];
    return {
      ops,
      path: {
        moveTo: (x, y) => ops.push(`M${x.toFixed(1)},${y.toFixed(1)}`),
        lineTo: (x, y) => ops.push(`L${x.toFixed(1)},${y.toFixed(1)}`),
        closePath: () => ops.push('Z'),
      },
    };
  };

  it('outlines a straight strip at half the width on both sides', () => {
    const r = record();
    const ok = traceStrip(r.path, [{ x: 0, y: 0 }, { x: 100, y: 0 }], 10);
    expect(ok).toBe(true);
    expect(r.ops).toEqual(['M0.0,10.0', 'L100.0,10.0', 'L100.0,-10.0', 'L0.0,-10.0', 'Z']);
  });

  it('keeps the width at a right angle bend with a mitre', () => {
    const r = record();
    traceStrip(r.path, [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], 10);
    // The inner side of the bend sits 10 m from both edges, at (90, 10).
    expect(r.ops[1]).toBe('L90.0,10.0');
  });

  it('refuses fewer than two points', () => {
    const r = record();
    expect(traceStrip(r.path, [{ x: 0, y: 0 }], 10)).toBe(false);
    expect(r.ops).toEqual([]);
  });
});
