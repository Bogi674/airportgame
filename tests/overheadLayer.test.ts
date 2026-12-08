import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BAND_COUNT, chunkKey, chunksPerSide, ChunkCache, OVERHEAD_KEY_BASE, type ChunkRequester } from '@render/chunks';
import { overheadBoundsOf, paintOverhead, paintTerminal, TERMINAL_KIT_PACKS, type Window } from '@render/markings/airfieldPaint';
import { ensureCells, newGrid } from '@shared/terminalOps';
import { ensurePacks } from '@render/sprites/fixtureKit';
import { bakeFixture } from '@render/sprites/fixtureSprite';
import { FIXTURE_KEYS } from '@shared/business';
import type { TerminalGrid } from '@shared/business';

/** A canvas context that accepts any call, so the fixture baker runs in node. */
function inertContext(): unknown {
  const target = (): void => undefined;
  const proxy: unknown = new Proxy(target, {
    get: (_t, prop) => (prop === 'canvas' ? { width: 1, height: 1 } : proxy),
    set: () => true,
    apply: () => proxy,
  });
  return proxy;
}

class StubCanvas {
  constructor(readonly width: number, readonly height: number) {}
  getContext(): unknown {
    return inertContext();
  }
}

/** A path whose every method does nothing. */
const StubPath = function StubPath(): unknown {
  return new Proxy({}, { get: () => () => undefined });
} as unknown as typeof Path2D;

beforeAll(async () => {
  vi.stubGlobal('OffscreenCanvas', StubCanvas);
  vi.stubGlobal('Path2D', StubPath);
  await ensurePacks(TERMINAL_KIT_PACKS);
});

/** Names of every drawing call a paint pass makes. */
function recorder(): { ctx: CanvasRenderingContext2D; calls: string[] } {
  const calls: string[] = [];
  const state: Record<string, unknown> = {};
  const ctx = new Proxy(state, {
    get(target, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop in target) return target[prop];
      return (): void => {
        calls.push(prop);
      };
    },
    set(target, prop, value: unknown) {
      if (typeof prop === 'string') target[prop] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

function gridWith(assets: string[]): TerminalGrid {
  const g = newGrid(1, 100, 100, 90);
  ensureCells(g, 0, 0, 5, 5);
  g.floor.fill(1);
  assets.forEach((asset, i) => g.props.push({ asset, x: 4 + i * 2, y: 4, rot: 0 }));
  return g;
}

// Tier 3, where overhead ops draw.
const SCALE = 32;
const WIN: Window = { minX: 0, minY: 0, maxX: 400, maxY: 400, scale: SCALE };
const DRAWING = ['fillRect', 'fill', 'stroke', 'drawImage'];

const imagesOf = (calls: string[]): number => calls.filter((c) => c === 'drawImage').length;

function passes(g: TerminalGrid): { floor: number; over: number } {
  const floor = recorder();
  paintTerminal(floor.ctx, g, WIN, [], 'floor');
  const over = recorder();
  paintTerminal(over.ctx, g, WIN, [], 'overhead');
  return { floor: imagesOf(floor.calls), over: imagesOf(over.calls) };
}

describe('overhead layer', () => {
  it('the overhead pass draws no floor shapes', () => {
    const g = gridWith(['screen.overheadSign']);
    const floor = recorder();
    paintTerminal(floor.ctx, g, WIN, [], 'floor');
    expect(floor.calls.some((c) => DRAWING.includes(c))).toBe(true);
    const over = recorder();
    paintTerminal(over.ctx, g, WIN, [], 'overhead');
    expect(over.calls.filter((c) => c === 'fillRect' || c === 'fill' || c === 'stroke')).toEqual([]);
  });

  it('an overhead prop draws in the overhead pass only', () => {
    const r = passes(gridWith(['screen.overheadSign']));
    expect(r.floor).toBe(0);
    expect(r.over).toBeGreaterThan(0);
  });

  it('a body prop without overhead ops draws in the floor pass only', () => {
    const r = passes(gridWith(['bench.beam3']));
    expect(r.floor).toBeGreaterThan(0);
    expect(r.over).toBe(0);
  });

  it('the overhead ops of a floor mount prop draw in the overhead pass', () => {
    const r = passes(gridWith(['service.smokingPoint']));
    expect(r.floor).toBeGreaterThan(0);
    expect(r.over).toBeGreaterThan(0);
  });

  it('an asset without overhead ops has no overhead sprite', () => {
    expect(bakeFixture('bench.beam3', 3, 0, SCALE, null, 'over')).toBeNull();
    expect(bakeFixture('service.smokingPoint', 3, 0, SCALE, null, 'over')).not.toBeNull();
  });

  it('the layers of one asset are cached apart', () => {
    const all = bakeFixture('service.smokingPoint', 3, 0, SCALE, null, 'all');
    const base = bakeFixture('service.smokingPoint', 3, 0, SCALE, null, 'base');
    const over = bakeFixture('service.smokingPoint', 3, 0, SCALE, null, 'over');
    expect(new Set([all, base, over]).size).toBe(3);
    expect(bakeFixture('service.smokingPoint', 3, 0, SCALE, null, 'over')).toBe(over);
  });

  it('paintOverhead leaves the transform reset', () => {
    const rec = recorder();
    paintOverhead(rec.ctx, [gridWith(['screen.overheadSign'])], [], 5, 0, 0);
    expect(rec.calls[rec.calls.length - 1]).toBe('setTransform');
  });

  it('only a terminal with overhead items has overhead bounds', () => {
    expect(overheadBoundsOf([gridWith(['bench.beam3'])])).toEqual([]);
    const b = overheadBoundsOf([gridWith(['bench.beam3', 'screen.overheadSign'])]);
    expect(b).toHaveLength(1);
    expect(b[0].maxX).toBeGreaterThan(b[0].minX);
  });

  it('a chunk cache with a filter never requests a rejected chunk', () => {
    const asked: number[] = [];
    const requester: ChunkRequester = { request: (key) => void asked.push(key) };
    const cache = new ChunkCache(requester, (_band, cx) => cx === 1);
    cache.update(4, 0, 0, 2, 0);
    expect(asked).toEqual([chunkKey(4, 1, 0)]);
    expect(cache.size).toBe(1);
  });

  it('overhead keys sit above every floor chunk key of every band', () => {
    for (let b = 0; b < BAND_COUNT; b++) {
      const side = chunksPerSide(b);
      expect(chunkKey(b, side - 1, side - 1)).toBeLessThan(OVERHEAD_KEY_BASE);
    }
  });
});

describe('overhead ops of kit sprites', () => {
  it('a floor mount prop whose sprite has overhead ops gives the terminal bounds', () => {
    const g = gridWith(['service.smokingPoint']);
    expect(overheadBoundsOf([g])).toHaveLength(1);
  });

  it('a kit fixture whose sprite has overhead ops gives the terminal bounds', () => {
    const g = gridWith([]);
    g.fixture[0] = FIXTURE_KEYS.indexOf('customs') + 1;
    expect(overheadBoundsOf([g])).toHaveLength(1);
  });
});
