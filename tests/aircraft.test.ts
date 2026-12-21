import { describe, expect, it } from 'vitest';
import { acr, AIRCRAFT, approachFromVref, codeFromSpan, wakeFromMtow, wakeSeparationSec } from '@data/aircraft';
import { spriteOf } from '@shared/aircraftVariant';
import raw from '../src/data/aircraft/aircraft.mvp.json';

const AIRCRAFT_FILE_ORDER: string[] = raw.aircraft.map((a) => a.id);

describe('aircraft data', () => {
  it('loads the 10 MVP 1 types first in their saved order, then the 32 MVP 2 types in file order (T105)', () => {
    expect(AIRCRAFT.slice(0, 10).map((a) => a.id)).toEqual(['b737_800', 'a320neo', 'b777_300er', 'b787_9', 'atr72_600', 'crj900', 'dash8_q400', 'c172s', 'c208b', 'kingair_360']);
    expect(AIRCRAFT.length).toBe(42);
    expect(AIRCRAFT.slice(10).every((a) => a.release === 'mvp2')).toBe(true);
    const fileOrder = AIRCRAFT.slice(10).map((a) => a.id);
    expect([...fileOrder].sort((p, q) => AIRCRAFT_FILE_ORDER.indexOf(p) - AIRCRAFT_FILE_ORDER.indexOf(q))).toEqual(fileOrder);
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
      const base = spriteOf(a);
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
});
