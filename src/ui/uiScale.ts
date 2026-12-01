import { useEffect, useState } from 'preact/hooks';
import { UI_SCALE } from '@data/index';

/** A saved UI scale: Auto, or one of the percent choices in the data file. */
export type UiScaleChoice = 'auto' | number;

const KEY = 'airfield.uiScale';
/** Setting options in the order the Settings screen shows them: Auto first, then the fixed percents. */
export const UI_SCALE_OPTIONS: readonly UiScaleChoice[] = ['auto', ...UI_SCALE.percents];

let choice: UiScaleChoice = 'auto';
const listeners = new Set<(factor: number) => void>();

/** Parses a saved value. Anything that is not 'auto' or a listed percent falls back to Auto. */
export function parseUiScale(v: string | null): UiScaleChoice {
  if (v === null) return 'auto';
  const n = Number(v);
  return UI_SCALE.percents.includes(n) ? n : 'auto';
}

/** Percent that Auto gives at this viewport width: the widest tier the width reaches. */
export function autoPercent(width: number): number {
  let percent = UI_SCALE.auto[0].percent;
  for (const tier of UI_SCALE.auto) {
    if (width >= tier.minWidth) percent = tier.percent;
  }
  return percent;
}

/** Percent the choice resolves to at this viewport width. */
export function resolveUiScale(next: UiScaleChoice, width: number): number {
  return next === 'auto' ? autoPercent(width) : next;
}

/** Factor the HUD is drawn at now: 1 is the 10 px baseline. JS positions multiply by it, like the --ui variable. */
export function uiScaleFactor(): number {
  const width = typeof window === 'undefined' ? 0 : window.innerWidth;
  return resolveUiScale(choice, width) / 100;
}

export function currentUiScale(): UiScaleChoice {
  return choice;
}

function storedUiScale(): UiScaleChoice {
  try {
    return parseUiScale(localStorage.getItem(KEY));
  } catch {
    /* private mode: Auto */
    return 'auto';
  }
}

/** Calls the listener with the new factor whenever it changes. Returns the unsubscribe function. */
export function subscribeUiScale(listener: (factor: number) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Factor of the HUD for a component: it rerenders when the choice or, under Auto, the window width changes it. */
export function useUiScaleFactor(): number {
  const [factor, setFactor] = useState(uiScaleFactor());
  useEffect(() => {
    setFactor(uiScaleFactor());
    return subscribeUiScale(setFactor);
  }, []);
  return factor;
}

function applyUiScale(next: UiScaleChoice): void {
  const before = uiScaleFactor();
  choice = next;
  const factor = uiScaleFactor();
  document.documentElement.style.setProperty('--ui', String(factor));
  if (factor !== before) listeners.forEach((listener) => listener(factor));
}

export function setUiScale(next: UiScaleChoice): void {
  applyUiScale(next);
  try {
    localStorage.setItem(KEY, String(next));
  } catch {
    /* private mode: the choice lasts for this session only */
  }
}

/** Applies the saved choice and follows the window width while the choice is Auto. */
export function initUiScale(): void {
  applyUiScale(storedUiScale());
  window.addEventListener('resize', () => {
    if (choice === 'auto') applyUiScale('auto');
  });
}
