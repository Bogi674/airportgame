import { describe, expect, it } from 'vitest';
import { FLOOR } from '@shared/business';
import { cellIndex } from '@shared/terminalOps';
import { NAV, NAV_SUB, buildNavGrid, navCellOf, navIndex } from '../src/sim/terminal/navGrid';
import { grid, put } from './zoningGrid';

describe('navigation grid', () => {
  it('marks sub cells without floor hard', () => {
    const g = grid(10, 10);
    g.floor[cellIndex(g, 3, 3)] = FLOOR.None;
    const n = buildNavGrid(g);
    expect(n.w).toBe(g.w * NAV_SUB);
    const s = navIndex(n, 6.25, 6.25);
    expect(n.kind[s]).toBe(NAV.Hard);
    expect(navCellOf(n, s)).toBe(cellIndex(g, 3, 3));
    expect(n.kind[navIndex(n, 2.25, 2.25)]).toBe(NAV.Open);
    expect(navIndex(n, -1000, 0)).toBe(-1);
  });

  it('opens only the lane of a security lane level 1', () => {
    const g = grid(40, 40);
    put(g, 'security', 16, 16, 0);
    const anchor = cellIndex(g, 16, 16);
    const n = buildNavGrid(g);
    // Footprint spans x 32 to 36 m and y 32 to 48 m at rotation 0, flow toward low y.
    for (let y = 32.25; y < 48; y += 0.5) {
      const open: number[] = [];
      for (let x = 32.25; x < 36; x += 0.5) {
        const s = navIndex(n, x, y);
        if (n.kind[s] === NAV.Open) {
          open.push(x);
          expect(n.owner[s]).toBe(anchor);
        } else expect(n.kind[s]).toBe(NAV.Hard);
      }
      expect(open).toHaveLength(y > 34.4 ? 2 : 1);
    }
    expect(n.kind[navIndex(n, 30.25, 40.25)]).toBe(NAV.Open);
    expect(n.owner[navIndex(n, 30.25, 40.25)]).toBe(-1);
  });

  it('makes a check in desk footprint all hard', () => {
    const g = grid(20, 20);
    put(g, 'checkIn', 4, 4, 0, 1);
    const n = buildNavGrid(g);
    const anchor = cellIndex(g, 4, 4);
    expect(n.owner[navIndex(n, 8.25, 8.25)]).toBe(-1);
    for (let y = 8.25; y < 10; y += 0.5) for (let x = 8.25; x < 10; x += 0.5) expect(n.kind[navIndex(n, x, y)]).toBe(NAV.Hard);
    expect(anchor).toBeGreaterThanOrEqual(0);
  });

  it('gives a bench prop prop sub cells', () => {
    const g = grid(20, 20);
    g.props.push({ asset: 'bench.beam3', x: 20, y: 20, rot: 0 });
    const n = buildNavGrid(g);
    expect(n.kind[navIndex(n, 20.25, 20.25)]).toBe(NAV.Prop);
    expect(n.kind[navIndex(n, 10.25, 10.25)]).toBe(NAV.Open);
  });

  it('draws a straight queue line two sub cells wide', () => {
    const g = grid(20, 20);
    g.queueLines.push({ pts: [10, 4, 10, 14], cost: 0 });
    const n = buildNavGrid(g);
    const row: number[] = [];
    for (let x = 8.25; x < 12; x += 0.5) if (n.lane[navIndex(n, x, 8.25)] === 0) row.push(x);
    expect(row).toEqual([9.75, 10.25]);
    expect(n.lane[navIndex(n, 10.25, 20)]).toBe(-1);
  });

  it('builds identical arrays twice', () => {
    const g = grid(40, 40);
    put(g, 'security', 16, 16, 1);
    g.props.push({ asset: 'bench.beam3', x: 6, y: 6, rot: 2 });
    g.queueLines.push({ pts: [10, 4, 10, 14], cost: 0 });
    const a = buildNavGrid(g);
    const b = buildNavGrid(g);
    expect(Array.from(b.kind)).toEqual(Array.from(a.kind));
    expect(Array.from(b.owner)).toEqual(Array.from(a.owner));
    expect(Array.from(b.lane)).toEqual(Array.from(a.lane));
  });
});
