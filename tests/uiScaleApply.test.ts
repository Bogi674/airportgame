import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Browser globals the UI scale module touches, stubbed because the suite runs in the node environment. */
interface Env {
  storage: Map<string, string>;
  vars: Map<string, string>;
  win: { innerWidth: number; addEventListener: (type: string, fn: () => void) => void };
  resize: () => void;
}

function stubBrowser(width: number): Env {
  const storage = new Map<string, string>();
  const vars = new Map<string, string>();
  let onResize: () => void = () => undefined;
  const win = {
    innerWidth: width,
    addEventListener: (_type: string, fn: () => void) => {
      onResize = fn;
    },
  };
  vi.stubGlobal('window', win);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  });
  vi.stubGlobal('document', { documentElement: { style: { setProperty: (k: string, v: string) => void vars.set(k, v) } } });
  return { storage, vars, win, resize: () => onResize() };
}

async function load() {
  vi.resetModules();
  const scale = await import('../src/ui/uiScale');
  const layout = await import('../src/ui/layout');
  return { ...scale, ...layout };
}

describe('UI scale apply and persist', () => {
  let env: Env;
  beforeEach(() => {
    env = stubBrowser(1440);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('setUiScale saves the choice and sets --ui', async () => {
    const { setUiScale, currentUiScale } = await load();
    setUiScale(150);
    expect(env.storage.get('airfield.uiScale')).toBe('150');
    expect(env.vars.get('--ui')).toBe('1.5');
    expect(currentUiScale()).toBe(150);
  });

  it('initUiScale restores the saved choice', async () => {
    env.storage.set('airfield.uiScale', '125');
    const { initUiScale } = await load();
    initUiScale();
    expect(env.vars.get('--ui')).toBe('1.25');
  });

  it('initUiScale re-resolves Auto when the window resizes', async () => {
    const { initUiScale } = await load();
    initUiScale();
    expect(env.vars.get('--ui')).toBe('1');
    env.win.innerWidth = 1920;
    env.resize();
    expect(env.vars.get('--ui')).toBe('1.15');
  });

  it('a resize leaves a fixed choice alone', async () => {
    const { setUiScale, initUiScale } = await load();
    initUiScale();
    setUiScale(80);
    env.win.innerWidth = 2560;
    env.resize();
    expect(env.vars.get('--ui')).toBe('0.8');
  });

  it('notifies subscribers only when the factor changes', async () => {
    const { setUiScale, subscribeUiScale } = await load();
    const seen: number[] = [];
    const off = subscribeUiScale((f) => seen.push(f));
    setUiScale(150);
    setUiScale(150);
    setUiScale(100);
    off();
    setUiScale(125);
    expect(seen).toEqual([1.5, 1]);
  });

  it('scaled multiplies a zone size by the current factor', async () => {
    const { setUiScale, scaled } = await load();
    setUiScale(100);
    expect(scaled(44)).toBe(44);
    setUiScale(150);
    expect(scaled(44)).toBe(66);
  });
});
