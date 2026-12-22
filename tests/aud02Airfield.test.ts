import { describe, expect, it } from 'vitest';
import { AIRFIELD, BUSINESS, SURFACE_SPEC } from '@data/index';
import type { Command } from '@sim/commands';
import { taxiwayArea, tierOf } from '@shared/surfaceRules';
import { towerLevelOf } from '@shared/towerBudget';
import { stripGradingCost, type BuildContext } from '@shared/validate';
import { buildTestAirport, ownedSim, run } from './helpers';

const ctxOf = (sim: ReturnType<typeof ownedSim>): BuildContext => ({
  heights: sim.site.heights,
  parcelId: sim.site.parcelId,
  parcelOwner: sim.parcelOwner,
});

describe('AUD-02 airfield fixes', () => {
  it('bumps towersVersion on tower upgrade undo/redo and refuses redo without funds', () => {
    const sim = ownedSim();
    expect(run(sim, { type: 'buildTower', x: 3500, y: 4000, level: 1 })).toEqual([]);
    const towerId = sim.airfield.data.towers![0].id;
    expect(run(sim, { type: 'upgradeTower', id: towerId })).toEqual([]);
    expect(towerLevelOf(sim.airfield.data)).toBe(2);

    const tv0 = sim.airfield.towersVersion;
    const bv0 = sim.business.version;
    expect(run(sim, { type: 'undo' })).toEqual([]);
    expect(sim.airfield.towersVersion).toBe(tv0 + 1);
    expect(sim.business.version).toBe(bv0 + 1);
    expect(sim.airfield.data.towers![0].level).toBe(1);
    expect(towerLevelOf(sim.airfield.data)).toBe(1);

    const upgradeCost = BUSINESS.tower.upgradeCost;
    sim.cash = upgradeCost - 1;
    expect(run(sim, { type: 'redo' })).toEqual([`insufficientFunds|cost=${upgradeCost}`]);
    expect(sim.cash).toBe(upgradeCost - 1);
    expect(sim.cash).toBeGreaterThanOrEqual(0);
    expect(sim.airfield.data.towers![0].level).toBe(1);
    expect(sim.airfield.towersVersion).toBe(tv0 + 1);
    expect(sim.business.version).toBe(bv0 + 1);

    sim.cash = upgradeCost;
    expect(run(sim, { type: 'redo' })).toEqual([]);
    expect(sim.cash).toBe(0);
    expect(sim.airfield.towersVersion).toBe(tv0 + 2);
    expect(sim.business.version).toBe(bv0 + 2);
    expect(sim.airfield.data.towers![0].level).toBe(2);
    expect(towerLevelOf(sim.airfield.data)).toBe(2);
  });

  it('does not bump airfield.version on refused reclassTaxiway or refused moveHolding', () => {
    const sim = ownedSim();
    buildTestAirport(sim, { standsPerRow: 2, ground: false });
    const t = sim.airfield.data.taxiways[0];
    const r = sim.airfield.data.runways[0];
    const conn = sim.airfield.data.taxiways.find((x) => x.points.some((p) => Math.abs(p.y - r.y1) < 120)) ?? t;
    const v0 = sim.airfield.version;
    const prevCode = t.code;
    const prevWidth = t.widthM;
    const prevCost = t.cost;

    const savedCash = sim.cash;
    sim.cash = 0;
    const evReclass = run(sim, { type: 'reclassTaxiway', id: t.id, code: 'E', surface: 'concrete', tier: 0 });
    expect(evReclass.some((e) => e.startsWith('insufficientFunds'))).toBe(true);
    expect(sim.airfield.version).toBe(v0);
    expect(t.code).toBe(prevCode);
    expect(t.widthM).toBe(prevWidth);
    expect(t.cost).toBe(prevCost);
    sim.cash = savedCash;

    const maxDist = AIRFIELD.holdingDistanceM[r.approach] + 250;
    const evHold = run(sim, { type: 'moveHolding', taxiwayId: conn.id, runwayId: r.id, side: 1, distM: maxDist });
    expect(evHold).toEqual(['holdBeyondTaxiway']);
    expect(sim.airfield.version).toBe(v0);
  });

  it('bumps groundVersion once on cutRoad and avoids spurious airfield.version bump on empty road cut and undo', () => {
    const sim = ownedSim();
    expect(run(sim, { type: 'buildRoad', points: [{ x: 3200, y: 4200 }, { x: 3400, y: 4200 }] })).toEqual([]);
    const road = sim.airfield.data.roads![0];
    const g0 = sim.airfield.groundVersion;
    const v0 = sim.airfield.version;

    expect(run(sim, { type: 'cutRoad', id: road.id, at: { x: 3270, y: 4200 }, at2: { x: 3330, y: 4200 } })).toEqual([]);
    expect(sim.airfield.groundVersion).toBe(g0 + 1);
    expect(sim.airfield.version).toBe(v0);
    expect(sim.airfield.data.roads!.length).toBe(2);

    // Cutting a whole road produces zero pieces; neither cut nor undo/redo may call full refresh().
    expect(run(sim, { type: 'buildRoad', points: [{ x: 3200, y: 4300 }, { x: 3230, y: 4300 }] })).toEqual([]);
    const wholeRoad = sim.airfield.data.roads![sim.airfield.data.roads!.length - 1];
    const g1 = sim.airfield.groundVersion;
    expect(run(sim, { type: 'cutRoad', id: wholeRoad.id, at: { x: 3200, y: 4300 }, at2: { x: 3230, y: 4300 } })).toEqual([]);
    expect(sim.airfield.groundVersion).toBe(g1 + 1);
    expect(sim.airfield.version).toBe(v0);

    expect(run(sim, { type: 'undo' })).toEqual([]);
    expect(sim.airfield.groundVersion).toBe(g1 + 2);
    expect(sim.airfield.version).toBe(v0);

    expect(run(sim, { type: 'redo' })).toEqual([]);
    expect(sim.airfield.groundVersion).toBe(g1 + 3);
    expect(sim.airfield.version).toBe(v0);
  });

  it('includes paved shoulders via taxiwayArea in makeTaxiway and startWorks', () => {
    const sim = ownedSim();
    const pts = [{ x: 4000, y: 5600 }, { x: 4400, y: 5600 }];
    expect(run(sim, { type: 'buildTaxiway', points: pts, code: 'E', kind: 'taxiway', surface: 'asphalt', tier: 0 })).toEqual([]);
    const t = sim.airfield.data.taxiways[0];
    const areaAsphalt = taxiwayArea({ points: pts, widthM: AIRFIELD.codes.E.taxiwayWidthM, code: 'E' }, 'asphalt');
    const factorAsphalt = tierOf('asphalt', 0).factor;
    const grading = stripGradingCost(ctxOf(sim), pts, AIRFIELD.codes.E.taxiwayWidthM);
    expect(t.cost).toBe(Math.round(areaAsphalt * SURFACE_SPEC.asphalt.costPerM2 * factorAsphalt) + grading);
    expect(areaAsphalt).toBeGreaterThan(400 * AIRFIELD.codes.E.taxiwayWidthM);

    expect(run(sim, { type: 'resurface', kind: 'taxiway', id: t.id, surface: 'concrete', tier: 1 })).toEqual([]);
    const areaConcrete = taxiwayArea(t, 'concrete');
    const factorConcrete = tierOf('concrete', 1).factor;
    expect(t.works?.cost).toBe(Math.round(areaConcrete * SURFACE_SPEC.concrete.costPerM2 * factorConcrete));
  });

  it('bumps airfield.version once on both same-surface and surface-changing reclassTaxiway', () => {
    const sim = ownedSim();
    const pts = [{ x: 4000, y: 5600 }, { x: 4400, y: 5600 }];
    expect(run(sim, { type: 'buildTaxiway', points: pts, code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 0 })).toEqual([]);
    const t = sim.airfield.data.taxiways[0];

    const v0 = sim.airfield.version;
    expect(run(sim, { type: 'reclassTaxiway', id: t.id, code: 'D', surface: 'asphalt', tier: 0 })).toEqual([]);
    expect(t.works).toBeUndefined();
    expect(sim.airfield.version).toBe(v0 + 1);

    const v1 = sim.airfield.version;
    expect(run(sim, { type: 'reclassTaxiway', id: t.id, code: 'E', surface: 'concrete', tier: 0 })).toEqual([]);
    expect(t.works).toBeDefined();
    expect(sim.airfield.version).toBe(v1 + 1);
  });

  it('clears airfield and sim undo/redo stacks on all 7 in-place mutating commands', () => {
    const cases: { name: string; setup?: (sim: ReturnType<typeof ownedSim>) => void; build: (sim: ReturnType<typeof ownedSim>) => Command }[] = [
      {
        name: 'editTaxiwayExtend',
        build: (sim) => ({ type: 'editTaxiway', id: sim.airfield.data.taxiways[0].id, op: 'extend', end: 'end', points: [{ x: 5900, y: 5190 }] }),
      },
      {
        name: 'editTaxiwayTrim',
        setup: (sim) => {
          expect(run(sim, { type: 'buildTaxiway', points: [{ x: 4000, y: 5600 }, { x: 4400, y: 5600 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 0 })).toEqual([]);
        },
        build: (sim) => ({
          type: 'editTaxiway',
          id: sim.airfield.data.taxiways[sim.airfield.data.taxiways.length - 1].id,
          op: 'trim',
          end: 'end',
          at: { x: 4200, y: 5600 },
        }),
      },
      {
        name: 'editTaxiwayCut',
        setup: (sim) => {
          expect(run(sim, { type: 'buildTaxiway', points: [{ x: 4000, y: 5600 }, { x: 4400, y: 5600 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 0 })).toEqual([]);
        },
        build: (sim) => ({
          type: 'editTaxiway',
          id: sim.airfield.data.taxiways[sim.airfield.data.taxiways.length - 1].id,
          op: 'cut',
          at: { x: 4100, y: 5600 },
          at2: { x: 4300, y: 5600 },
        }),
      },
      {
        name: 'reclassRunway',
        build: (sim) => ({ type: 'reclassRunway', id: sim.airfield.data.runways[0].id, code: 'D', approach: 'precision' }),
      },
      {
        name: 'resizeRunwayExtend',
        build: (sim) => ({ type: 'resizeRunway', id: sim.airfield.data.runways[0].id, end: 'b', deltaM: 200 }),
      },
      {
        name: 'resizeRunwayShorten',
        setup: (sim) => {
          expect(run(sim, { type: 'resizeRunway', id: sim.airfield.data.runways[0].id, end: 'b', deltaM: 300 })).toEqual([]);
        },
        build: (sim) => ({ type: 'resizeRunway', id: sim.airfield.data.runways[0].id, end: 'b', deltaM: -200 }),
      },
      {
        name: 'reverseTaxiway',
        build: (sim) => ({ type: 'reverseTaxiway', id: sim.airfield.data.taxiways[0].id }),
      },
      {
        name: 'resurfaceRunway',
        build: (sim) => ({ type: 'resurface', kind: 'runway', id: sim.airfield.data.runways[0].id, surface: 'concrete', tier: 1 }),
      },
      {
        name: 'resurfaceTaxiway',
        build: (sim) => ({ type: 'resurface', kind: 'taxiway', id: sim.airfield.data.taxiways[0].id, surface: 'concrete', tier: 1 }),
      },
      {
        name: 'reclassTaxiway',
        build: (sim) => ({ type: 'reclassTaxiway', id: sim.airfield.data.taxiways[0].id, code: 'D', surface: 'asphalt', tier: 0 }),
      },
      {
        name: 'turnPadAdd',
        build: (sim) => ({ type: 'turnPad', runwayId: sim.airfield.data.runways[0].id, end: 'a', side: 'left' }),
      },
      {
        name: 'turnPadRemove',
        setup: (sim) => {
          expect(run(sim, { type: 'turnPad', runwayId: sim.airfield.data.runways[0].id, end: 'a', side: 'left' })).toEqual([]);
        },
        build: (sim) => ({ type: 'turnPad', runwayId: sim.airfield.data.runways[0].id, end: 'a', side: null }),
      },
    ];

    for (const c of cases) {
      const sim = ownedSim();
      buildTestAirport(sim, { standsPerRow: 2, ground: false });
      c.setup?.(sim);
      expect(run(sim, { type: 'buildTower', x: 3500, y: 4000, level: 1 })).toEqual([]);
      expect(run(sim, { type: 'buildTower', x: 3600, y: 4000, level: 1 })).toEqual([]);
      expect(run(sim, { type: 'undo' })).toEqual([]);
      expect(sim.airfield.canUndo).toBe(true);
      expect(sim.airfield.canRedo).toBe(true);
      expect(sim.canUndo).toBe(true);
      expect(sim.canRedo).toBe(true);

      expect(run(sim, c.build(sim))).toEqual([]);
      expect(sim.airfield.canUndo, `${c.name}: airfield.canUndo`).toBe(false);
      expect(sim.airfield.canRedo, `${c.name}: airfield.canRedo`).toBe(false);
      expect(sim.canUndo, `${c.name}: sim.canUndo`).toBe(false);
      expect(sim.canRedo, `${c.name}: sim.canRedo`).toBe(false);
    }
  });
});
