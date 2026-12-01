import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StateCreator } from 'zustand/vanilla';
import { useToolStore } from '../src/ui/stores/toolStore';

// The store is plain zustand state, so the tests run it without the React binding.
vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  return {
    create: <T>(init: StateCreator<T>) => {
      const store = createStore<T>(init);
      return Object.assign(() => store.getState(), store);
    },
  };
});

describe('edit mode selection (R6-07b)', () => {
  beforeEach(() => useToolStore.setState({ selection: null, editSel: null }));

  it('keeps Edit mode while the same object stays selected', () => {
    const runway = { kind: 'runway', id: 1 } as const;
    useToolStore.getState().set({ selection: runway });
    useToolStore.getState().set({ editSel: runway });
    expect(useToolStore.getState().editSel).toEqual(runway);
  });

  it('drops Edit mode when the selection clears, so a reselect opens Select mode', () => {
    const runway = { kind: 'runway', id: 1 } as const;
    useToolStore.getState().set({ selection: runway, editSel: runway });
    useToolStore.getState().set({ selection: null });
    expect(useToolStore.getState().editSel).toBeNull();
    useToolStore.getState().set({ selection: runway });
    expect(useToolStore.getState().editSel).toBeNull();
  });

  it('drops Edit mode when another object is selected', () => {
    useToolStore.getState().set({ selection: { kind: 'runway', id: 1 }, editSel: { kind: 'runway', id: 1 } });
    useToolStore.getState().set({ selection: { kind: 'taxiway', id: 1 } });
    expect(useToolStore.getState().editSel).toBeNull();
  });
});
