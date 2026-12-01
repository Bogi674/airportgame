import { UI_SCALE } from '@data/index';

/** A saved UI scale: Auto, or one of the percent choices in the data file. */
export type UiScaleChoice = 'auto' | number;

const KEY = 'airfield.uiScale';
/** Fallback percent when no Auto tier fits, which the data schema rules out. */
const BASE_PERCENT = 100;

/** Setting options in the order the Settings screen shows them: Auto first, then the fixed percents. */
export const UI_SCALE_OPTIONS: readonly UiScaleChoice[] = ['auto', ...UI_SCALE.percents];

let choice: UiScaleChoice = 'auto';

/** Parses a saved value. Anything that is not 'auto' or a listed percent falls back to Auto. */
export function parseUiScale(v: string | null): UiScaleChoice {
  if (v === null) return 'auto';
  const n = Number(v);
  return UI_SCALE.percents.includes(n) ? n : 'auto';
}

/** Percent that Auto gives at this viewport width: the widest tier the width reaches. */
export function autoPercent(width: number): number {
  let percent = BASE_PERCENT;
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

function applyUiScale(next: UiScaleChoice): void {
  choice = next;
  document.documentElement.style.setProperty('--ui', String(uiScaleFactor()));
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
