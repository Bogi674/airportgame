import { describe, expect, it } from 'vitest';
import { acr, AIRCRAFT, aircraftFileSchema, approachFromVref, codeFromSpan, SPRITE_BASES, wakeFromMtow, wakeSchema, wakeSeparationSec } from '@data/aircraft';
import raw from '../src/data/aircraft/aircraft.mvp.json';
import wakeJson from '../src/data/wake.json';

describe('aircraft data', () => {
  it('loads the 10 MVP 1 types', () => {
    expect(AIRCRAFT.map((a) => a.id).sort()).toEqual(['a320neo', 'atr72_600', 'b737_800', 'b777_300er', 'b787_9', 'c172s', 'c208b', 'crj900', 'dash8_q400', 'kingair_360']);
  });

  it('derived code, wake and approach category match the data file for every type', () => {
    for (const a of AIRCRAFT) {
      expect(codeFromSpan(a.dimensions.wingspanM), a.id).toBe(a.derivedForReading.code);
      expect(wakeFromMtow(a.weights.mtowKg), a.id).toBe(a.derivedForReading.wake);
      expect(approachFromVref(a.performance.vrefKt), a.id).toBe(a.derivedForReading.approachCategory);
    }
  });

  it('every type has a sprite base with matching length', () => {
    for (const a of AIRCRAFT) {
      const base = SPRITE_BASES[a.sprite.base];
      expect(base, a.id).toBeDefined();
      expect(Math.abs(base.L - a.dimensions.lengthM) / a.dimensions.lengthM, a.id).toBeLessThan(0.05);
    }
  });

  it('pavement load grows with weight', () => {
    const by = (id: string) => AIRCRAFT.find((a) => a.id === id)!;
    expect(acr(by('c172s'), 'asphalt')).toBeLessThan(acr(by('a320neo'), 'asphalt'));
    expect(acr(by('a320neo'), 'asphalt')).toBeLessThan(acr(by('b777_300er'), 'asphalt'));
    expect(acr(by('a320neo'), 'concrete')).toBeCloseTo(acr(by('a320neo'), 'asphalt') * 1.1, 6);
  });

  it('wake separation grows with the leader category', () => {
    expect(wakeSeparationSec('H', 'L')).toBeGreaterThan(wakeSeparationSec('M', 'L'));
    expect(wakeSeparationSec('L', 'H')).toBe(0);
  });

  it('classifies superheavy wake category J by MTOW or ICAO type', () => {
    expect(wakeFromMtow(575000)).toBe('J');
    expect(wakeFromMtow(447700)).toBe('H');
    expect(wakeFromMtow(400000, 'A388')).toBe('J');
  });

  it('aircraftFileSchema rejects unknown sprite keys, unknown spriteBases keys, and missing sprite.base', () => {
    expect(aircraftFileSchema.safeParse(raw).success).toBe(true);

    const badSprite = structuredClone(raw) as { aircraft: { sprite: Record<string, unknown> }[] };
    badSprite.aircraft[0].sprite.unknownField = 1;
    expect(aircraftFileSchema.safeParse(badSprite).success).toBe(false);

    const badBaseEntry = structuredClone(raw) as { spriteBases: Record<string, Record<string, unknown>> };
    const firstKey = Object.keys(badBaseEntry.spriteBases)[0];
    badBaseEntry.spriteBases[firstKey].unknownBaseField = true;
    expect(aircraftFileSchema.safeParse(badBaseEntry).success).toBe(false);

    const missingBase = structuredClone(raw) as { aircraft: { sprite: { base: string } }[] };
    missingBase.aircraft[0].sprite.base = 'nonexistent_base_key';
    expect(aircraftFileSchema.safeParse(missingBase).success).toBe(false);
  });

  it('wakeSchema rejects unknown keys, negative separation, and wrong matrix length', () => {
    expect(wakeSchema.safeParse(wakeJson).success).toBe(true);

    const badKey = { ...structuredClone(wakeJson), extra: 1 };
    expect(wakeSchema.safeParse(badKey).success).toBe(false);

    const badNeg = structuredClone(wakeJson);
    badNeg.minSeparationSec[0][0] = -1;
    expect(wakeSchema.safeParse(badNeg).success).toBe(false);

    const badRows = structuredClone(wakeJson);
    badRows.minSeparationSec.pop();
    expect(wakeSchema.safeParse(badRows).success).toBe(false);

    const badCols = structuredClone(wakeJson);
    badCols.minSeparationSec[0].pop();
    expect(wakeSchema.safeParse(badCols).success).toBe(false);
  });
});
