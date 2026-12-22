import { describe, expect, it } from 'vitest';
import { GSE_INDEX, STAND_SIZES } from '@data/index';
import { Sim } from '@sim/sim';
import { MAX_VEHICLES } from '@sim/vehicles/gse';
import { migrate } from '@sim/save/migrations';
import { packTyped, unpackTyped } from '@sim/save/pack';
import { buildTestAirport, buildTestTerminal, OPTIONS, ownedSim, run } from './helpers';

interface SaveV54 {
  version: number;
  airfield: { stands: unknown[] };
  traffic: { arrays: Record<string, string> };
  journeys: { hi: number; arrays: Record<string, string> };
  vehicles: {
    arrays: Record<string, string>;
    count: number;
    outUnit: number;
    phase: number;
    roadsCurrent: boolean;
  };
}

function makeV54Save(): SaveV54 {
  const sim = ownedSim();
  sim.cash = 80_000_000;
  buildTestAirport(sim, { standsPerRow: 4 });
  buildTestTerminal(sim, { shop: true });
  const raw = JSON.parse(JSON.stringify(sim.serialize())) as SaveV54;
  raw.version = 54;
  raw.journeys.arrays.spendBudget = packTyped(new Uint16Array(raw.journeys.hi));
  raw.traffic.arrays.ignoreLocks = packTyped(new Uint8Array(64));

  const nS = raw.airfield.stands.length;
  const v = 0;
  const v2 = 1;
  const active = unpackTyped(raw.vehicles.arrays.active!, Uint8Array);
  const kind = unpackTyped(raw.vehicles.arrays.kind!, Uint8Array);
  const state = unpackTyped(raw.vehicles.arrays.state!, Uint8Array);
  const owner = unpackTyped(raw.vehicles.arrays.owner!, Int32Array);
  const rStand = unpackTyped(raw.vehicles.arrays.rStand!, Int32Array);
  const counted = unpackTyped(raw.vehicles.arrays.counted!, Uint8Array);

  active[v] = 1;
  kind[v] = GSE_INDEX.catering;
  state[v] = 6;
  owner[v] = -1;
  rStand[v] = nS;

  active[v2] = 1;
  kind[v2] = GSE_INDEX.beltloader;
  state[v2] = 6;
  owner[v2] = -1;
  rStand[v2] = 0;
  counted[v2] = 1;

  raw.vehicles.arrays.active = packTyped(active);
  raw.vehicles.arrays.kind = packTyped(kind);
  raw.vehicles.arrays.state = packTyped(state);
  raw.vehicles.arrays.owner = packTyped(owner);
  raw.vehicles.arrays.rStand = packTyped(rStand);
  raw.vehicles.arrays.counted = packTyped(counted);
  delete raw.vehicles.arrays.fromUnit;
  raw.vehicles.count = 2;
  raw.vehicles.outUnit = 1;
  return raw;
}

describe('AUD-02 save v55 migration and determinism', () => {
  it('migrates v54 to v55, populates fromUnit, drops spendBudget, and decrements outUnit after stand count changes', () => {
    const v54 = makeV54Save();
    const migrated = migrate(JSON.parse(JSON.stringify(v54)) as SaveV54);
    expect(migrated.version).toBe(55);
    const journeys = migrated.journeys as { arrays: Record<string, unknown> };
    expect(journeys.arrays.spendBudget).toBeUndefined();

    const vehicles = migrated.vehicles as { arrays: Record<string, string> };
    const fromUnit = unpackTyped(vehicles.arrays.fromUnit!, Uint8Array);
    expect(fromUnit.length).toBe(MAX_VEHICLES);
    expect(fromUnit[0]).toBe(1);
    expect(fromUnit[1]).toBe(0);

    const restored = new Sim('GOLDEN-0001', OPTIONS);
    expect(() => restored.restore(v54)).not.toThrow();
    expect((restored.gse.saveState() as { outUnit: number }).outUnit).toBe(1);

    const standsBefore = restored.airfield.data.stands.length;
    const problems = run(
      restored,
      {
        type: 'buildApron',
        polygon: [
          { x: 4500, y: 5260 },
          { x: 4650, y: 5260 },
          { x: 4650, y: 5400 },
          { x: 4500, y: 5400 },
        ],
        surface: 'concrete',
        tier: 2,
      },
      {
        type: 'buildStands',
        x: 4575,
        y: 5330,
        headingDeg: 180,
        count: 1,
        spacingM: STAND_SIZES.medium.widthM,
        standType: 'remote',
        size: 'medium',
      },
    );
    expect(problems).toEqual([]);
    expect(restored.airfield.data.stands.length).toBe(standsBefore + 1);
    expect((restored.gse.saveState() as { outUnit: number }).outUnit).toBe(0);
    expect(restored.gse.count).toBe(0);
  });

  it('is deterministic over 2000 ticks and across save/restore at tick 1000', () => {
    const setup = (): Sim => {
      const sim = ownedSim('AUD02-DET-1');
      sim.cash = 80_000_000;
      buildTestAirport(sim, { standsPerRow: 4 });
      buildTestTerminal(sim, { shop: true });
      run(sim, { type: 'signAirline', airlineId: 0, sign: true });
      run(sim, { type: 'setTestTraffic', perHour: 20, turnScale: 0.1 });
      return sim;
    };

    const a = setup();
    for (let t = 0; t < 2000; t++) a.step();

    const b = setup();
    for (let t = 0; t < 1000; t++) b.step();
    const saved = JSON.parse(JSON.stringify(b.serialize())) as unknown;
    const c = new Sim('AUD02-DET-1', OPTIONS);
    c.restore(saved);
    expect(c.stateHash()).toBe(b.stateHash());

    for (let t = 0; t < 1000; t++) {
      b.step();
      c.step();
    }

    expect(b.stateHash()).toBe(a.stateHash());
    expect(c.stateHash()).toBe(a.stateHash());
  }, 60000);
});
