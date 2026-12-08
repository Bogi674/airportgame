import { describe, expect, it } from 'vitest';
import { BRAND_COLORS, brandReadable, contrastRatio, onBrandColor } from '../src/ui/airportIdentity';

describe('onBrandColor', () => {
  it('gives dark text on gold and white on a dark blue', () => {
    expect(onBrandColor('#d4a017')).toBe('#0f2240');
    expect(onBrandColor('#0b3c5d')).toBe('#ffffff');
  });

  it('reaches WCAG AA 4.5:1 on every offered brand color', () => {
    for (const c of BRAND_COLORS) expect(contrastRatio(c, onBrandColor(c))).toBeGreaterThanOrEqual(4.5);
  });

  it('flags a mid tone custom color as hard to read and accepts every offered color (BUG1)', () => {
    expect(brandReadable('#808080')).toBe(false);
    for (const c of BRAND_COLORS) expect(brandReadable(c)).toBe(true);
  });
});
