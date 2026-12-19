import { describe, expect, it } from 'vitest';
import { FLOOR } from '@shared/business';
import { cellIndex } from '@shared/terminalOps';
import { NAV, NAV_SUB, buildNavGrid, navCellOf, navIndex, type NavGrid } from '../src/sim/terminal/navGrid';
import { fillNavField, navEnter, navStep } from '../src/sim/passengers/paxMotion';
import type { TerminalGrid } from '@shared/business';
import { AUD, stepAud } from '@shared/terminalZones';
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

  it('lets walkers through a small door only within its clear width', () => {
    const g = grid(10, 10);
    // door.s on the horizontal edge above cell (3, 5): 2 m of edge, 0.9 m clear, so only its two middle sub cells pass.
    g.openings.push({ h: 1, x: 3, y: 5, kind: 0, side: 0, flip: 0 });
    const n = buildNavGrid(g);
    const above = (k: number): number => navIndex(n, 6 + 0.25 + k * 0.5, 9.75);
    const below = (k: number): number => navIndex(n, 6 + 0.25 + k * 0.5, 10.25);
    for (let k = 0; k < NAV_SUB; k++) {
      const open = k === 1 || k === 2;
      expect(navStep(n, g, above(k), 3, below(k)), `down ${k}`).toBe(open);
      expect(navStep(n, g, below(k), 2, above(k)), `up ${k}`).toBe(open);
    }
    // The edges beside the door carry no frame.
    expect(navStep(n, g, navIndex(n, 4.25, 9.75), 3, navIndex(n, 4.25, 10.25))).toBe(true);
  });

  it('cuts only the outer sub cells of a large door', () => {
    const g = grid(10, 10);
    // door.l on the vertical edges left of cells (5, 2) and (5, 3): 4 m, 3.2 m clear.
    g.openings.push({ h: 0, x: 5, y: 2, kind: 2, side: 0, flip: 0 });
    const n = buildNavGrid(g);
    for (let k = 0; k < 2 * NAV_SUB; k++) {
      const y = 4.25 + k * 0.5;
      const open = k > 0 && k < 2 * NAV_SUB - 1;
      expect(navStep(n, g, navIndex(n, 9.75, y), 1, navIndex(n, 10.25, y)), `${k}`).toBe(open);
    }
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

  it('navStep equals the full rule on every sub cell and direction for a plain, a seat and a lane mouth goal', () => {
    const g = grid(40, 40);
    for (let x = 10; x <= 24; x += 2) put(g, 'checkIn', x, 20, 0, 1);
    put(g, 'security', 30, 4, 0);
    g.props.push({ asset: 'bench.beam3', x: 50, y: 50, rot: 0 });
    g.queueLines.push({ pts: [6, 56, 20, 56, 20, 66], cost: 0 });
    const n = buildNavGrid(g);
    const pick = (test: (s: number) => boolean): number => {
      for (let s = 0; s < n.kind.length; s++) if (test(s)) return s;
      throw new Error('no sub cell');
    };
    const goals = [
      pick((s) => n.kind[s] === NAV.Open && n.owner[s] === -1 && n.lane[s]! < 0),
      pick((s) => n.kind[s] === NAV.Prop),
      pick((s) => n.lane[s]! >= 0),
    ];
    const DXS = [-1, 1, 0, 0];
    const DYS = [0, 0, -1, 1];
    for (const goal of goals) {
      for (let s = 0; s < n.kind.length; s++) {
        const sx = s % n.w;
        const sy = (s - sx) / n.w;
        for (let d = 0; d < 4; d++) {
          expect(navStep(n, g, s, d, goal)).toBe(fullRule(n, g, sx, sy, d, goal, DXS, DYS));
        }
      }
    }
  });

  it('fills a windowed flow field equal to the full grid field inside the window', () => {
    const g = grid(60, 60);
    for (let x = 10; x <= 24; x += 2) put(g, 'checkIn', x, 20, 0, 1);
    const n = buildNavGrid(g);
    const goal = navIndex(n, 40.25, 50.25);
    const queue = new Int32Array(n.w * n.h);
    const full = new Uint16Array(n.w * n.h);
    fillNavField(n, g, goal, full, queue);
    const gx = goal % n.w;
    const gy = (goal - gx) / n.w;
    const radius = 64;
    const win = { x0: Math.max(0, gx - radius), y0: Math.max(0, gy - radius), w: 0, h: 0 };
    win.w = Math.min(n.w - 1, gx + radius) - win.x0 + 1;
    win.h = Math.min(n.h - 1, gy + radius) - win.y0 + 1;
    expect(win.w).toBeLessThan(n.w);
    const part = new Uint16Array(win.w * win.h);
    fillNavField(n, g, goal, part, queue, false, win);
    for (let y = 0; y < win.h; y++) {
      for (let x = 0; x < win.w; x++) {
        const f = full[(y + win.y0) * n.w + x + win.x0]!;
        expect(part[y * win.w + x], `sub ${x + win.x0},${y + win.y0}`).toBe(f);
      }
    }
  });
});

/** The rule before the pass table: neighbour on the grid, zone access across a cell edge, neighbour enterable. */
function fullRule(n: NavGrid, g: TerminalGrid, sx: number, sy: number, d: number, goal: number, dxs: number[], dys: number[]): boolean {
  const nx = sx + dxs[d]!;
  const ny = sy + dys[d]!;
  if (nx < 0 || ny < 0 || nx >= n.w || ny >= n.h) return false;
  const cx = Math.floor(sx / NAV_SUB);
  const cy = Math.floor(sy / NAV_SUB);
  const across = cx !== Math.floor(nx / NAV_SUB) || cy !== Math.floor(ny / NAV_SUB);
  if (across && (stepAud(n.access, g, cx, cy, d) & AUD.Pax) === 0) return false;
  return navEnter(n, ny * n.w + nx, goal);
}
