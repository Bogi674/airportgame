import { describe, expect, it } from 'vitest';
import raw from '@data/aircraft/aircraft.mvp.json';
import { SPRITE_BASES, type AircraftSpec } from '@data/aircraft';
import { resolveVariant, spriteOf, type SpriteVariant } from '@shared/aircraftVariant';
import { buildGeometry, extent } from '../src/render/sprites/geometry';

const all = (raw as unknown as { aircraft: AircraftSpec[] }).aircraft;

describe('sprite variants', () => {
  it('rebuild every Phase 1 type within 1 percent of its length and span', () => {
    for (const a of all) {
      const g = buildGeometry(spriteOf(a));
      const e = extent(g);
      expect(Math.abs(e.length - a.dimensions.lengthM) / a.dimensions.lengthM, `${a.id} length ${e.length}`).toBeLessThan(0.01);
      expect(Math.abs(e.span - a.dimensions.wingspanM) / a.dimensions.wingspanM, `${a.id} span ${e.span}`).toBeLessThan(0.01);
    }
  });

  it('leaves a type without overrides equal to its base', () => {
    const base = SPRITE_BASES.a333!;
    expect(resolveVariant(base, { base: 'a333' })).toEqual(base);
  });

  it('keeps stations ahead of the wing and moves those behind the tail by both plugs', () => {
    const base = SPRITE_BASES.b738!;
    const v: SpriteVariant = { base: 'b738', plugFwd: 1.57, plugAft: 1.07 };
    const s = resolveVariant(base, v);
    expect(s.doors![0]).toBe(base.doors![0]);
    expect(s.doors![1]).toBeCloseTo(base.doors![1]! + 2.64, 6);
    expect(s.wing.x).toBeCloseTo(base.wing.x + 1.57, 6);
    expect(s.engines![0]!.x).toBeCloseTo(base.engines![0]!.x + 1.57, 6);
    expect(s.L).toBeCloseTo(base.L + 2.64, 6);
  });

  it('drops the cabin windows of a freighter and ends its upper deck early', () => {
    const f = all.find((a) => a.id === 'b747_400f')!;
    const s = spriteOf(f);
    expect(s.windows).toBeNull();
    expect(s.upper!.y1).toBe(14.5);
  });
});

describe('MVP 1 types', () => {
  it('resolve to exactly their base, so their footprints and sprites do not change', () => {
    for (const a of all.filter((t) => t.release === 'mvp1')) expect(spriteOf(a), a.id).toEqual(SPRITE_BASES[a.sprite.base]);
  });
});
