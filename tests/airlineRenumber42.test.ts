import { describe, expect, it } from 'vitest';
import { migrate, remapSeriesAirlines42, type SaveData } from '@sim/save/migrations';

const FLEETS = [[1], [2], [1], [4]];

function airlines(): { id: number; fleet: number[] }[] {
  return [0, 0, 0, 3].map((id, i) => ({ id, fleet: FLEETS[i]! }));
}

function rawSeries(): { airline: number; typeIdx: number }[] {
  return [
    { airline: 0, typeIdx: 2 },
    { airline: 0, typeIdx: 1 },
    { airline: 3, typeIdx: 4 },
    { airline: 0, typeIdx: 9 },
  ];
}

describe('save 42 series airlines', () => {
  it('helper moves series whose type identifies one airline', () => {
    const series = rawSeries();
    const list = airlines();
    remapSeriesAirlines42(list.map((a) => a.id), list, series);
    expect(series.map((s) => s.airline)).toEqual([1, 0, 3, 0]);
  });

  it('migrate renumbers airlines and remaps series', () => {
    const raw = { version: 41, business: { airlines: airlines(), market: { series: rawSeries(), nextSeries: 4 } } } as unknown as SaveData;
    const out = migrate(raw) as unknown as { business: { airlines: { id: number }[]; market: { series: { airline: number }[] } } };
    expect(out.business.airlines.map((a) => a.id)).toEqual([0, 1, 2, 3]);
    expect(out.business.market.series.map((s) => s.airline)).toEqual([1, 0, 3, 0]);
  });
});
