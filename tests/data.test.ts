import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import airfieldCodesJson from '../src/data/airfield_codes.json';
import paintJson from '../src/data/paint.json';
import needsJson from '../src/data/needs.json';
import arrivalsJson from '../src/data/arrivals.json';
import departuresJson from '../src/data/departures.json';
import marketJson from '../src/data/market.json';
import profilesJson from '../src/data/profiles.json';
import peopleJson from '../src/data/people.json';
import staffJson from '../src/data/staff.json';
import standSizesJson from '../src/data/stand_sizes.json';
import surfacesJson from '../src/data/surfaces.json';
import businessJson from '../src/data/business.json';
import baggageJson from '../src/data/baggage.json';
import gseJson from '../src/data/gse.json';
import groundJson from '../src/data/ground.json';
import spritesJson from '../src/data/sprites.json';
import standAccessJson from '../src/data/stand_access.json';
import turnaroundsJson from '../src/data/turnarounds.json';
import tenantsJson from '../src/data/tenants.json';
import eventsJson from '../src/data/events.json';
import uiScaleJson from '../src/data/ui_scale.json';
import fixturesCatalogJson from '../src/data/fixtures/catalog.json';
import wakeJson from '../src/data/wake.json';
import aircraftMvpJson from '../src/data/aircraft/aircraft.mvp.json';
import { AIRFIELD, PEOPLE, STAFF, STAND_SIZES, SURFACE_SPEC } from '../src/data/index';
import { aircraftFileSchema, wakeSchema } from '../src/data/aircraft';
import { airfieldCodesSchema, businessSchema, paintSchema, standSizesSchema, surfacesSchema } from '../src/data/schemas';
import { needsSchema } from '../src/data/schemas/needs';
import { arrivalsSchema } from '../src/data/schemas/arrivals';
import { departuresSchema } from '../src/data/schemas/departures';
import { marketSchema } from '../src/data/schemas/market';
import { peopleSchema } from '../src/data/schemas/people';
import { profilesSchema } from '../src/data/schemas/profiles';
import { staffSchema } from '../src/data/schemas/staff';
import { baggageSchema } from '../src/data/schemas/baggage';
import { gseSchema } from '../src/data/schemas/gse';
import { groundSchema } from '../src/data/schemas/ground';
import { spritesSchema } from '../src/data/schemas/sprites';
import { standAccessSchema } from '../src/data/schemas/standAccess';
import { turnaroundsSchema } from '../src/data/schemas/turnarounds';
import { tenantsSchema } from '../src/data/schemas/tenants';
import { eventsSchema } from '../src/data/schemas/events';
import { uiScaleSchema } from '../src/data/schemas/uiScale';
import { fixtureCatalogSchema } from '../src/data/schemas/fixtures';

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

/** Every path to an object key in a JSON value, so each field can be removed in turn. */
function keyPaths(v: Json, prefix: string[] = []): string[][] {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return [];
  const out: string[][] = [];
  for (const [k, child] of Object.entries(v)) {
    out.push([...prefix, k]);
    out.push(...keyPaths(child, [...prefix, k]));
  }
  return out;
}

function without(v: Json, path: string[]): Json {
  const copy = structuredClone(v) as { [k: string]: Json };
  let node = copy;
  for (const k of path.slice(0, -1)) node = node[k] as { [k: string]: Json };
  delete node[path[path.length - 1]];
  return copy;
}

const FILES: [string, Json, ZodType][] = [
  ['airfield_codes.json', airfieldCodesJson as Json, airfieldCodesSchema],
  ['surfaces.json', surfacesJson as Json, surfacesSchema],
  ['stand_sizes.json', standSizesJson as Json, standSizesSchema],
  ['paint.json', paintJson as Json, paintSchema],
];

const ALL_DATA_FILES: [string, Record<string, unknown>, ZodType][] = [
  ['airfield_codes.json', airfieldCodesJson, airfieldCodesSchema],
  ['surfaces.json', surfacesJson, surfacesSchema],
  ['stand_sizes.json', standSizesJson, standSizesSchema],
  ['paint.json', paintJson, paintSchema],
  ['business.json', businessJson, businessSchema],
  ['baggage.json', baggageJson, baggageSchema],
  ['market.json', marketJson, marketSchema],
  ['gse.json', gseJson, gseSchema],
  ['ground.json', groundJson, groundSchema],
  ['people.json', peopleJson, peopleSchema],
  ['needs.json', needsJson, needsSchema],
  ['arrivals.json', arrivalsJson, arrivalsSchema],
  ['departures.json', departuresJson, departuresSchema],
  ['profiles.json', profilesJson, profilesSchema],
  ['sprites.json', spritesJson, spritesSchema],
  ['staff.json', staffJson, staffSchema],
  ['stand_access.json', standAccessJson, standAccessSchema],
  ['turnarounds.json', turnaroundsJson, turnaroundsSchema],
  ['tenants.json', tenantsJson, tenantsSchema],
  ['events.json', eventsJson, eventsSchema],
  ['ui_scale.json', uiScaleJson, uiScaleSchema],
  ['fixtures/catalog.json', fixturesCatalogJson, fixtureCatalogSchema],
  ['wake.json', wakeJson, wakeSchema],
  ['aircraft/aircraft.mvp.json', aircraftMvpJson, aircraftFileSchema],
];

describe('data files', () => {
  for (const [name, json, schema] of FILES) {
    it(`${name} validates`, () => {
      expect(schema.safeParse(json).success).toBe(true);
    });

    it(`${name} fails on any missing field`, () => {
      const paths = keyPaths(json);
      expect(paths.length).toBeGreaterThan(5);
      for (const p of paths) {
        const r = schema.safeParse(without(json, p));
        if (r.success) throw new Error(`${name} still validates without ${p.join('.')}`);
      }
    });

    it(`${name} rejects unknown fields`, () => {
      expect(schema.safeParse({ ...(json as object), extra: 1 }).success).toBe(false);
    });
  }

  for (const [name, json, schema] of ALL_DATA_FILES) {
    it(`${name} validates, rejects unknown top-level key, and fails without required top-level keys`, () => {
      expect(schema.safeParse(json).success).toBe(true);
      expect(schema.safeParse({ ...json, __unknownExtra: 1 }).success).toBe(false);
      for (const key of Object.keys(json)) {
        const copy = { ...json };
        delete copy[key];
        const r = schema.safeParse(copy);
        if (r.success) throw new Error(`${name} still validates without top-level key ${key}`);
      }
    });
  }
});

describe('tower paint', () => {
  it('paint tower block has 5 levels', () => {
    expect(paintJson.tower.levels).toHaveLength(5);
  });

  it('schema rejects a level with cabM 16', () => {
    const bad = structuredClone(paintJson);
    bad.tower.levels[4].cabM = 16;
    expect(paintSchema.safeParse(bad).success).toBe(false);
  });

  it('schema rejects heights that do not rise', () => {
    const bad = structuredClone(paintJson);
    bad.tower.levels[1].heightM = bad.tower.levels[0].heightM;
    expect(paintSchema.safeParse(bad).success).toBe(false);
  });
});

describe('revision 2 tables', () => {
  it('taxiway codes follow table 2.3', () => {
    const table = { A: [7.5, 13, 9.25, 0], B: [10.5, 18, 12.75, 0], C: [15, 25, 17.5, 5], D: [18, 30, 21, 5.5], E: [23, 38, 26.5, 5.5], F: [25, 42, 29.5, 7.5] } as const;
    for (const [code, [width, turn, inner, shoulder]] of Object.entries(table)) {
      const row = AIRFIELD.codes[code as keyof typeof table];
      expect(row.taxiwayWidthM).toBe(width);
      expect(row.turnRadiusM).toBe(turn);
      expect(row.turnRadiusM - row.taxiwayWidthM / 2).toBeCloseTo(inner, 6);
      expect(row.taxiwayShoulderM).toBe(shoulder);
    }
  });

  it('stand sizes follow table 3.2', () => {
    const table = { small: [30, 24, 16.5, 3, null], medium: [45, 52, 24.5, 4.5, 6], large: [80, 88, 42.5, 7.5, 6], xl: [95, 94, 50.5, 7.5, 6] } as const;
    for (const [size, [w, depth, fork, wingtip, nose]] of Object.entries(table)) {
      const s = STAND_SIZES[size as keyof typeof table];
      expect([s.widthM, s.depthM, s.forkRadiusM, s.wingtipClearanceM, s.noseClearanceM]).toEqual([w, depth, fork, wingtip, nose]);
    }
    expect(STAND_SIZES.xl.mergeable).toBe(true);
    expect(STAND_SIZES.large.mergeable || STAND_SIZES.medium.mergeable || STAND_SIZES.small.mergeable).toBe(false);
  });

  it('large and extra large stands and codes D to F are paved only', () => {
    for (const size of ['large', 'xl'] as const) expect(STAND_SIZES[size].surfaces).toEqual(['asphalt', 'concrete']);
    for (const s of ['grass', 'dirt', 'gravel'] as const) {
      expect(SURFACE_SPEC[s].allowedCodes).toEqual(['A', 'B', 'C']);
      expect(SURFACE_SPEC[s].paint).toBe('markers');
    }
    for (const s of ['asphalt', 'concrete'] as const) expect(SURFACE_SPEC[s].allowedCodes).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
  });
});

describe('people sample spacing', () => {
  it('profiles validate with the walk sample block', () => {
    expect(profilesSchema.safeParse(profilesJson).success).toBe(true);
  });

  it('rejects dwellTries above the spiral size', () => {
    const bad = structuredClone(profilesJson);
    bad.walkSample.dwellTries = 50;
    expect(profilesSchema.safeParse(bad).success).toBe(false);
  });
});

describe('passenger needs and group sizes', () => {
  it('needs.json validates', () => {
    expect(needsSchema.safeParse(needsJson).success).toBe(true);
  });

  it('factor with min above max fails', () => {
    const bad = structuredClone(needsJson);
    bad.factor = { min: 1.3, max: 0.7 };
    expect(needsSchema.safeParse(bad).success).toBe(false);
  });

  it('an unknown fixture name fails', () => {
    const bad = structuredClone(needsJson);
    bad.needs.hunger.fixtures = ['pizzaHut'];
    expect(needsSchema.safeParse(bad).success).toBe(false);
  });
});

describe('departure journey values (T79)', () => {
  it('departures.json validates', () => {
    expect(departuresSchema.safeParse(departuresJson).success).toBe(true);
  });

  it('a referralShare above 1 fails', () => {
    const bad = structuredClone(departuresJson);
    bad.service.eGate.referralShare = 1.5;
    expect(departuresSchema.safeParse(bad).success).toBe(false);
  });

  it('zero passport servers fail', () => {
    const bad = structuredClone(departuresJson);
    bad.service.passport.servers = 0;
    expect(departuresSchema.safeParse(bad).success).toBe(false);
  });
});

describe('arrival journey values', () => {
  it('arrivals.json validates', () => {
    expect(arrivalsSchema.safeParse(arrivalsJson).success).toBe(true);
  });

  it('a negative doorOpenS fails', () => {
    const bad = structuredClone(arrivalsJson);
    bad.doorOpenS = -1;
    expect(arrivalsSchema.safeParse(bad).success).toBe(false);
  });

  it('a redShare above 1 fails', () => {
    const bad = structuredClone(arrivalsJson);
    bad.service.customs.redShare = 1.5;
    expect(arrivalsSchema.safeParse(bad).success).toBe(false);
  });

  it('an unknown profile in noGateProfiles fails', () => {
    const bad = structuredClone(arrivalsJson);
    bad.service.eGate.noGateProfiles = ['pilot'];
    expect(arrivalsSchema.safeParse(bad).success).toBe(false);
  });

  it('market.json without internationalShare fails', () => {
    const bad = structuredClone(marketJson);
    delete (bad.destinations as Partial<typeof marketJson.destinations>).internationalShare;
    expect(marketSchema.safeParse(bad).success).toBe(false);
  });
});

describe('airport staff', () => {
  it('staff.json validates', () => {
    expect(staffSchema.safeParse(staffJson).success).toBe(true);
  });

  it('a station with role pilot fails', () => {
    const bad = structuredClone(staffJson);
    (bad.stations.checkIn as { role: string }).role = 'pilot';
    expect(staffSchema.safeParse(bad).success).toBe(false);
  });

  it('a station with need 0 fails', () => {
    const bad = structuredClone(staffJson);
    bad.stations.gateDesk.need = 0;
    expect(staffSchema.safeParse(bad).success).toBe(false);
  });

  it('skill min above max fails', () => {
    const bad = structuredClone(staffJson);
    bad.skill = { min: 1.2, max: 1.1 };
    expect(staffSchema.safeParse(bad).success).toBe(false);
  });

  it('two shift starts fail', () => {
    const bad = structuredClone(staffJson);
    bad.shifts.startsH = [6, 14] as unknown as typeof bad.shifts.startsH;
    expect(staffSchema.safeParse(bad).success).toBe(false);
  });

  it('an unknown fixture key in stations fails', () => {
    const bad = { ...structuredClone(staffJson), stations: { ...staffJson.stations, pizzaHut: { role: 'agent', need: 1 } } };
    expect(staffSchema.safeParse(bad).success).toBe(false);
  });
});

describe('staff recipes in people.json', () => {
  it('validates with 16 staff recipes', () => {
    expect(peopleSchema.safeParse(peopleJson).success).toBe(true);
    expect(PEOPLE.staff).toHaveLength(16);
  });

  it('has every role sprite id among the staff recipes', () => {
    for (const role of [STAFF.roles.agent, STAFF.roles.security, STAFF.roles.border]) {
      for (const id of role.sprites) {
        expect(id).toBeGreaterThanOrEqual(1);
        expect(id).toBeLessThanOrEqual(PEOPLE.staff.length);
      }
    }
  });

  it('rejects a staff recipe with epaulettes 5', () => {
    const bad = structuredClone(peopleJson) as { staff: { epaulettes?: number }[] };
    bad.staff[0]!.epaulettes = 5;
    expect(peopleSchema.safeParse(bad).success).toBe(false);
  });
});

describe('cross-field schema invariants', () => {
  it('gseSchema rejects duplicate vehicle ids, self-tow, and unknown towedBy', () => {
    const dup = structuredClone(gseJson);
    dup.vehicles.push(structuredClone(dup.vehicles[0]));
    expect(gseSchema.safeParse(dup).success).toBe(false);

    const selfTow = structuredClone(gseJson);
    selfTow.vehicles[0].towedBy = selfTow.vehicles[0].id;
    expect(gseSchema.safeParse(selfTow).success).toBe(false);

    const badTow = structuredClone(gseJson);
    badTow.vehicles[0].towedBy = 'ghostTractor';
    expect(gseSchema.safeParse(badTow).success).toBe(false);
  });

  it('turnaroundsSchema rejects duplicate task ids, unknown GSE kinds, unknown after deps, and non-DAG order', () => {
    const dup = structuredClone(turnaroundsJson);
    dup.tasks.push({ ...structuredClone(dup.tasks[0]), after: [] });
    expect(turnaroundsSchema.safeParse(dup).success).toBe(false);

    const badKind = structuredClone(turnaroundsJson);
    badKind.tasks[0].kind = 'hovercraft';
    expect(turnaroundsSchema.safeParse(badKind).success).toBe(false);

    const unknownDep = structuredClone(turnaroundsJson);
    unknownDep.tasks[0].after = ['missingTask'];
    expect(turnaroundsSchema.safeParse(unknownDep).success).toBe(false);

    const selfDep = structuredClone(turnaroundsJson);
    selfDep.tasks[0].after = [selfDep.tasks[0].id];
    expect(turnaroundsSchema.safeParse(selfDep).success).toBe(false);

    const forwardDep = structuredClone(turnaroundsJson);
    if (forwardDep.tasks.length >= 2) {
      forwardDep.tasks[0].after = [forwardDep.tasks[1].id];
      expect(turnaroundsSchema.safeParse(forwardDep).success).toBe(false);
    }
  });

  it('baggageSchema rejects out-of-range carousel defaultSize and out-of-bounds footprint ports', () => {
    const badDefault = structuredClone(baggageJson);
    badDefault.carousel.defaultSize = badDefault.carousel.sizes.length;
    expect(baggageSchema.safeParse(badDefault).success).toBe(false);

    const badMachineIn = structuredClone(baggageJson);
    badMachineIn.footprints.machine.in = [badMachineIn.footprints.machine.w, 0];
    expect(baggageSchema.safeParse(badMachineIn).success).toBe(false);

    const badMachineOut = structuredClone(baggageJson);
    badMachineOut.footprints.machine.out = [0, badMachineOut.footprints.machine.d];
    expect(baggageSchema.safeParse(badMachineOut).success).toBe(false);

    const badBayIn = structuredClone(baggageJson);
    badBayIn.footprints.bay.in = [Math.min(...badBayIn.footprints.bay.widths), 0];
    expect(baggageSchema.safeParse(badBayIn).success).toBe(false);

    const badBayOut = structuredClone(baggageJson);
    badBayOut.footprints.bay.outFromRight = Math.min(...badBayOut.footprints.bay.widths);
    expect(baggageSchema.safeParse(badBayOut).success).toBe(false);

    const badCarouselIn = structuredClone(baggageJson);
    badCarouselIn.footprints.carousel.in = [Math.min(...badCarouselIn.carousel.sizes.map((s) => s.w)), 0];
    expect(baggageSchema.safeParse(badCarouselIn).success).toBe(false);
  });

  it('marketSchema rejects inverted ranges, renewalWeeks >= contractWeeks, and non-ascending stars.cuts', () => {
    const badKm = structuredClone(marketJson);
    badKm.destinations.minKm = badKm.destinations.maxKm + 1;
    expect(marketSchema.safeParse(badKm).success).toBe(false);

    const badSize = structuredClone(marketJson);
    badSize.destinations.minSize = badSize.destinations.maxSize + 1;
    expect(marketSchema.safeParse(badSize).success).toBe(false);

    const badWin = structuredClone(marketJson);
    badWin.series.windowStartFirstMin = badWin.series.windowStartLastMin + 1;
    expect(marketSchema.safeParse(badWin).success).toBe(false);

    const badRenewal = structuredClone(marketJson);
    badRenewal.series.renewalWeeks = badRenewal.series.contractWeeks;
    expect(marketSchema.safeParse(badRenewal).success).toBe(false);

    const badStage = structuredClone(marketJson);
    badStage.series.stageKm.regional = [badStage.series.stageKm.regional[1] + 1, badStage.series.stageKm.regional[1]];
    expect(marketSchema.safeParse(badStage).success).toBe(false);

    const badSatBounds = structuredClone(marketJson);
    badSatBounds.satisfaction.start = badSatBounds.satisfaction.max + 1;
    expect(marketSchema.safeParse(badSatBounds).success).toBe(false);

    const badSatThresh = structuredClone(marketJson);
    badSatThresh.satisfaction.endBelow = badSatThresh.satisfaction.cancelBelow + 1;
    expect(marketSchema.safeParse(badSatThresh).success).toBe(false);

    const badCuts = structuredClone(marketJson);
    if (badCuts.stars.cuts.length >= 2) {
      badCuts.stars.cuts[1] = badCuts.stars.cuts[0];
      expect(marketSchema.safeParse(badCuts).success).toBe(false);
    }
  });

  it('airfieldCodesSchema enforces positive perCode/perApproach and nonnegative runwayWorks.approachDays', () => {
    const badCode = structuredClone(airfieldCodesJson);
    badCode.turnPad.widthM.A = 0;
    expect(airfieldCodesSchema.safeParse(badCode).success).toBe(false);

    const badApproach = structuredClone(airfieldCodesJson);
    badApproach.holdingDistanceM.visual = 0;
    expect(airfieldCodesSchema.safeParse(badApproach).success).toBe(false);

    const okWorkZero = structuredClone(airfieldCodesJson);
    okWorkZero.runwayWorks.approachDays.visual = 0;
    expect(airfieldCodesSchema.safeParse(okWorkZero).success).toBe(true);

    const badWorkNeg = structuredClone(airfieldCodesJson);
    badWorkNeg.runwayWorks.approachDays.visual = -1;
    expect(airfieldCodesSchema.safeParse(badWorkNeg).success).toBe(false);
  });
});
