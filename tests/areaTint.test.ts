import { describe, expect, it, vi } from 'vitest';
import type { StateCreator } from 'zustand/vanilla';
import { EMPTY_AIRFIELD, type Runway } from '@shared/airfield';
import type { Ghost } from '@shared/ghost';
import { useGameStore } from '../src/ui/stores/gameStore';
import { useToolStore, type AreaKind } from '../src/ui/stores/toolStore';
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

const runway = { id: 1, x1: 10, y1: 50, x2: 90, y2: 50, headingDeg: 90, lengthM: 80, widthM: 30, shoulderM: 5 } as Runway;

describe('area bulldoze tint', () => {
  it('follows the checklist, the box and the airfield while the cursor rests', () => {
    const ghosts: (Ghost | null)[] = [];
    const c = new ToolController({ send: () => undefined, setGhost: (g) => ghosts.push(g), zoom: () => 1, setHighlight: () => undefined, setCursor: () => undefined, setGuide: () => undefined });
    const af = { ...EMPTY_AIRFIELD, runways: [runway] };
    useGameStore.setState({ airfield: af });
    const filter = useToolStore.getState().areaFilter;
    useToolStore.getState().set({ tool: 'demolish', bulldozeMode: 'area', areaBox: { x0: 0, y0: 0, x1: 100, y1: 100 }, areaFilter: { ...filter, runways: true } });
    c.refreshArea();
    expect(ghosts.at(-1)?.items?.length).toBe(1);

    const unchecked: Record<AreaKind, boolean> = { ...useToolStore.getState().areaFilter, runways: false };
    useToolStore.getState().set({ areaFilter: unchecked });
    c.refreshArea();
    expect(ghosts.at(-1)?.items).toEqual([]);

    useToolStore.getState().set({ areaFilter: { ...unchecked, runways: true }, areaBox: { x0: 0, y0: 0, x1: 40, y1: 100 } });
    c.refreshArea();
    expect(ghosts.at(-1)?.items).toEqual([]);

    useToolStore.getState().set({ areaBox: { x0: 0, y0: 0, x1: 100, y1: 100 } });
    useGameStore.setState({ airfield: { ...af, runways: [] } });
    c.refreshArea();
    expect(ghosts.at(-1)?.items).toEqual([]);
  });

  it('reuses the item list while nothing changed', () => {
    const ghosts: (Ghost | null)[] = [];
    const c = new ToolController({ send: () => undefined, setGhost: (g) => ghosts.push(g), zoom: () => 1, setHighlight: () => undefined, setCursor: () => undefined, setGuide: () => undefined });
    useGameStore.setState({ airfield: { ...EMPTY_AIRFIELD, runways: [runway] } });
    useToolStore.getState().set({ tool: 'demolish', bulldozeMode: 'area', areaBox: { x0: 0, y0: 0, x1: 100, y1: 100 }, areaFilter: { ...useToolStore.getState().areaFilter, runways: true } });
    c.refreshArea();
    c.refreshArea();
    expect(ghosts.length).toBe(2);
    expect(ghosts[1]?.items).toBe(ghosts[0]?.items);
  });
});

describe('area bulldoze heading', () => {
  const drag = (view: number, af: typeof EMPTY_AIRFIELD, from: { x: number; y: number }, to: { x: number; y: number }): number | undefined => {
    const c = new ToolController({ send: () => undefined, setGhost: () => undefined, zoom: () => 1, setHighlight: () => undefined, setCursor: () => undefined, setGuide: () => undefined, viewHeading: () => view });
    useGameStore.setState({ airfield: af });
    useToolStore.getState().set({ tool: 'demolish', bulldozeMode: 'area', areaBox: null });
    const mods = { shift: false, alt: false };
    c.down(from, mods);
    c.move(to, mods);
    c.up(to, mods);
    return useToolStore.getState().areaBox?.headingDeg;
  };

  it('squares up with the camera on open ground', () => {
    expect(drag(30, EMPTY_AIRFIELD, { x: 500, y: 500 }, { x: 560, y: 540 })).toBe(30);
  });

  it('takes the runway under the press, turned to the quarter nearest the camera', () => {
    const tilted = { ...runway, headingDeg: 100 } as Runway;
    expect(drag(10, { ...EMPTY_AIRFIELD, runways: [tilted] }, { x: 50, y: 50 }, { x: 80, y: 70 })).toBe(10);
    expect(drag(80, { ...EMPTY_AIRFIELD, runways: [tilted] }, { x: 50, y: 50 }, { x: 80, y: 70 })).toBe(100);
  });
});
