import { describe, expect, it } from 'vitest';
import { autoPercent, parseUiScale, resolveUiScale, UI_SCALE_OPTIONS } from '../src/ui/uiScale';

describe('UI scale Auto resolver', () => {
  it('uses 100 percent at 1440 wide, 115 at 1920 and 140 at 2560', () => {
    expect(autoPercent(1440) / 100).toBe(1);
    expect(autoPercent(1920) / 100).toBe(1.15);
    expect(autoPercent(2560) / 100).toBe(1.4);
  });

  it('keeps 100 percent just below each tier', () => {
    expect(autoPercent(1919)).toBe(100);
    expect(autoPercent(2559)).toBe(115);
  });

  it('returns a fixed choice unchanged whatever the width', () => {
    expect(resolveUiScale(150, 1280)).toBe(150);
    expect(resolveUiScale('auto', 2560)).toBe(140);
  });

  it('offers Auto first, then the listed percents', () => {
    expect(UI_SCALE_OPTIONS[0]).toBe('auto');
    expect(UI_SCALE_OPTIONS).toContain(80);
    expect(UI_SCALE_OPTIONS).toContain(150);
  });
});

describe('UI scale stored value', () => {
  it('parses a listed percent', () => {
    expect(parseUiScale('125')).toBe(125);
    expect(parseUiScale('auto')).toBe('auto');
  });

  it('falls back to Auto for invalid or missing values', () => {
    expect(parseUiScale(null)).toBe('auto');
    expect(parseUiScale('')).toBe('auto');
    expect(parseUiScale('77')).toBe('auto');
    expect(parseUiScale('big')).toBe('auto');
  });
});
