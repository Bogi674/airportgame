import { describe, expect, it } from 'vitest';
import { nightStrength } from '@render/nightTint';

const NIGHT = { color: '#8796c8', duskMinute: 20 * 60, dawnMinute: 6 * 60, fadeMinutes: 60 };

describe('night tint (R6-13)', () => {
  it('is off by day and full in the middle of the night', () => {
    expect(nightStrength(12 * 60, NIGHT)).toBe(0);
    expect(nightStrength(19 * 60 + 59, NIGHT)).toBe(0);
    expect(nightStrength(0, NIGHT)).toBe(1);
    expect(nightStrength(3 * 60, NIGHT)).toBe(1);
  });

  it('fades in after dusk and out before dawn, inside the hours the top bar shows the moon', () => {
    expect(nightStrength(20 * 60, NIGHT)).toBe(0);
    expect(nightStrength(20 * 60 + 30, NIGHT)).toBeCloseTo(0.5);
    expect(nightStrength(21 * 60, NIGHT)).toBe(1);
    expect(nightStrength(5 * 60 + 30, NIGHT)).toBeCloseTo(0.5);
    expect(nightStrength(6 * 60, NIGHT)).toBe(0);
  });

  it('reads the data file', () => {
    expect(nightStrength(0)).toBe(1);
    expect(nightStrength(12 * 60)).toBe(0);
  });
});
