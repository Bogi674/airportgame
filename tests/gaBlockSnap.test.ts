import { describe, expect, it, vi } from 'vitest';
import type { StateCreator } from 'zustand/vanilla';
import { STAND_SIZES } from '@data/index';
import { ACCEPT_GA, compassVector, EMPTY_AIRFIELD, type Apron, type AirfieldPayload, type Stand, type Taxiway } from '@shared/airfield';
import { GA_BLOCK_BACK_M, GA_BLOCK_DEPTH_M, GA_BLOCK_SIDE_M } from '@shared/apronPricing';
import type { Ghost } from '@shared/ghost';
import type { Command } from '@sim/commands';
import { sizeCode } from '@shared/standSizes';
import { snapStandRow } from '@shared/standSnap';
import { useGameStore } from '../src/ui/stores/gameStore';
import { useToolStore } from '../src/ui/stores/toolStore';
import { ToolController } from '../src/ui/tools/controller';

// The UI stores run without a renderer here: zustand's vanilla store stands in for the hook.
vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  return {
    create: <T>(init: StateCreator<T>) => {
      const store = createStore<T>(init);
      return Object.assign(() => store.getState(), store);
    },
  };
});

/** A code C taxiway along y = 0 from x = -500 to 500. */
const taxi = {
  id: 7,
  cost: 0,
  kind: 'taxiway',
  points: [
    { x: -500, y: 0 },
    { x: 500, y: 0 },
  ],
  code: 'C',
  widthM: 23,
  surface: 'asphalt',
  pcr: 50,
  condition: 100,
  oneWay: false,
  name: 'A',
} as Taxiway;

const none = { shift: false, alt: false };

function harness(af: AirfieldPayload): { c: ToolController; ghosts: (Ghost | null)[]; sent: Command[] } {
  const ghosts: (Ghost | null)[] = [];
  const sent: Command[] = [];
  const c = new ToolController({ send: (cmd) => sent.push(cmd), setGhost: (g) => ghosts.push(g), zoom: () => 1, setHighlight: () => undefined, setCursor: () => undefined, setGuide: () => undefined });
  useGameStore.setState({ airfield: af });
  useToolStore.getState().set({ tool: 'gaBlock', gaCount: 3, standHeading: null });
  return { c, ghosts, sent };
}

describe('GA block snap', () => {
  it('leads in from a taxiway and sends that heading', () => {
    const { c, ghosts, sent } = harness({ ...EMPTY_AIRFIELD, taxiways: [taxi] });
    c.move({ x: 40, y: 70 }, none);
    const g = ghosts.at(-1);
    expect(g?.valid).toBe(true);
    // South of the taxiway, so the stands face south.
    expect(g?.label?.text).toContain('180');
    c.up({ x: 40, y: 70 }, none);
    const cmd = sent.at(-1);
    expect(cmd?.type).toBe('buildGaBlock');
    if (cmd?.type === 'buildGaBlock') expect(cmd.headingDeg).toBe(180);
  });

  it('moves the block to abut a built stand instead of overlapping it', () => {
    const first = snapStandRow({ x: 40, y: 70 }, 'small', [taxi], [], null);
    if (!first) throw new Error('no snap');
    const built: Stand = {
      id: 1,
      cost: 0,
      number: '1',
      x: first.x,
      y: first.y,
      headingDeg: first.headingDeg,
      type: 'remote',
      size: 'small',
      code: sizeCode('small'),
      surface: 'asphalt',
      pushback: 'auto',
      accepts: ACCEPT_GA,
    };
    const { c, sent } = harness({ ...EMPTY_AIRFIELD, taxiways: [taxi], stands: [built] });
    const at = { x: built.x + STAND_SIZES.small.widthM + 3, y: 70 };
    c.move(at, none);
    c.up(at, none);
    const cmd = sent.at(-1);
    if (cmd?.type !== 'buildGaBlock') throw new Error('no block sent');
    const w = STAND_SIZES.small.widthM;
    const d = compassVector(cmd.headingDeg);
    for (let i = 0; i < cmd.count; i++) {
      const sx = cmd.x + d.x * GA_BLOCK_BACK_M - d.y * w * i;
      const sy = cmd.y + d.y * GA_BLOCK_BACK_M + d.x * w * i;
      expect(Math.hypot(sx - built.x, sy - built.y)).toBeGreaterThanOrEqual(w - 0.5);
    }
  });

  it('slides flush onto an apron edge when no taxiway leads in', () => {
    const apron = {
      id: 1,
      cost: 0,
      polygon: [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
        { x: 200, y: 200 },
        { x: 0, y: 200 },
      ],
      surface: 'asphalt',
      pcr: 50,
      condition: 100,
    } as Apron;
    const { c, sent } = harness({ ...EMPTY_AIRFIELD, aprons: [apron] });
    c.move({ x: 6, y: 100 }, none);
    c.up({ x: 6, y: 100 }, none);
    const cmd = sent.at(-1);
    if (cmd?.type !== 'buildGaBlock') throw new Error('no block sent');
    // Heading 0 runs the row along +x, so the block side sits GA_BLOCK_SIDE_M left of the command point.
    expect(cmd.headingDeg).toBe(0);
    expect(cmd.x - GA_BLOCK_SIDE_M).toBeCloseTo(0, 6);
  });

  const apron200 = {
    id: 1,
    cost: 0,
    polygon: [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 200 },
      { x: 0, y: 200 },
    ],
    surface: 'asphalt',
    pcr: 50,
    condition: 100,
  } as Apron;

  const builtAt = (x: number): Stand => {
    const s = snapStandRow({ x, y: 70 }, 'small', [taxi], [], null);
    if (!s) throw new Error('no snap');
    return { id: 1, cost: 0, number: '1', x: s.x, y: s.y, headingDeg: s.headingDeg, type: 'remote', size: 'small', code: sizeCode('small'), surface: 'asphalt', pushback: 'auto', accepts: ACCEPT_GA };
  };

  it('puts the cursor on the last stand when the first row is blocked', () => {
    const w = STAND_SIZES.small.widthM;
    const { c, sent } = harness({ ...EMPTY_AIRFIELD, taxiways: [taxi], stands: [builtAt(40 - 2 * w)] });
    c.move({ x: 40, y: 70 }, none);
    c.up({ x: 40, y: 70 }, none);
    const cmd = sent.at(-1);
    if (cmd?.type !== 'buildGaBlock') throw new Error('no block sent');
    // Heading 180 runs the row toward -x, so the cursor stand is the row's last and its first sits 2w to +x.
    expect(cmd.headingDeg).toBe(180);
    expect(cmd.x).toBeCloseTo(40 + 2 * w, 0);
  });

  it('places free under Alt, on the raw point', () => {
    const { c, sent } = harness({ ...EMPTY_AIRFIELD, taxiways: [taxi], aprons: [apron200] });
    const alt = { shift: false, alt: true };
    c.move({ x: 40, y: 23 }, alt);
    c.up({ x: 40, y: 23 }, alt);
    const cmd = sent.at(-1);
    if (cmd?.type !== 'buildGaBlock') throw new Error('no block sent');
    expect(cmd.x).toBe(40);
    expect(cmd.y).toBe(23);
  });

  it('slides the front edge flush and marks the apron edge', () => {
    const { c, ghosts, sent } = harness({ ...EMPTY_AIRFIELD, aprons: [apron200] });
    c.move({ x: 50, y: 23 }, none);
    expect(ghosts.at(-1)?.tip).toBeDefined();
    c.up({ x: 50, y: 23 }, none);
    const cmd = sent.at(-1);
    if (cmd?.type !== 'buildGaBlock') throw new Error('no block sent');
    // Heading 0 faces -y, so the front edge is GA_BLOCK_DEPTH_M - GA_BLOCK_BACK_M ahead of the command point.
    expect(cmd.x).toBeCloseTo(50, 6);
    expect(cmd.y - (GA_BLOCK_DEPTH_M - GA_BLOCK_BACK_M)).toBeCloseTo(0, 6);
  });

  it('commits where the ghost showed its first stand', () => {
    const { c, ghosts, sent } = harness({ ...EMPTY_AIRFIELD, taxiways: [taxi] });
    c.move({ x: 40, y: 70 }, none);
    const first = ghosts.at(-1)?.preview?.stands?.[0];
    c.up({ x: 40, y: 70 }, none);
    const cmd = sent.at(-1);
    if (cmd?.type !== 'buildGaBlock' || !first) throw new Error('no block or ghost');
    const d = compassVector(cmd.headingDeg);
    expect(cmd.x + d.x * GA_BLOCK_BACK_M).toBeCloseTo(first.x, 0);
    expect(cmd.y + d.y * GA_BLOCK_BACK_M).toBeCloseTo(first.y, 0);
  });

  it('snaps a free GA block to a node of the apron grid when no flush or row snap applies', () => {
    const big = { ...apron200, polygon: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 2000 }, { x: 0, y: 2000 }] } as Apron;
    const { c, sent } = harness({ ...EMPTY_AIRFIELD, version: 1, aprons: [big] });
    useToolStore.getState().set({ snapMode: { gaBlock: 'grid' } });
    c.move({ x: 1001.3, y: 1003.7 }, none);
    c.up({ x: 1001.3, y: 1003.7 }, none);
    const cmd = sent.at(-1);
    if (cmd?.type !== 'buildGaBlock') throw new Error('no block sent');
    expect(cmd.x % 2).toBeCloseTo(0, 6);
    expect(cmd.y % 2).toBeCloseTo(0, 6);
  });
});
