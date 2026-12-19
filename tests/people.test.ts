import { describe, expect, it } from 'vitest';
import peopleJson from '../src/data/people.json';
import { PEOPLE, PROFILES, STAFF } from '../src/data/index';
import { peopleSchema } from '../src/data/schemas/people';
import { RECIPE_COUNT, memberHash, pickRecipe, staffRecipe } from '../src/render/sprites/peopleRecipes';
import { personOps, opsBounds, type ShapeOp } from '../src/render/sprites/peopleShapes';
import { peopleTierForZoom } from '../src/render/sprites/peopleAtlas';
import { PeopleSelection } from '../src/render/peopleSelect';
import { PACK_MARGIN_M, packFile, packGroup, recipeFootprint } from '../src/render/peoplePack';
import { PeopleMotion } from '../src/render/peopleMotion';
import { createSnapshotBuffer, createSnapshotViews, PEOPLE_MODE, SnapHeader, SNAPSHOT_PEOPLE_CAPACITY, STAFF_PROFILE_BASE, type SnapshotViews } from '../src/shared/snapshot';
import { FIGURE_FRAME } from '../src/render/peoplePack';
import { AIRCRAFT } from '@data/aircraft';
import { Stage, arrivalStage } from '@sim/passengers/journeys';
import type { Sim } from '@sim/sim';
import { ZONE } from '@shared/business';
import { cellIndex, cornerWorld } from '@shared/terminalOps';
import { buildArrivalTerminal, buildTestAirport, ownedSim } from './helpers';

const SEED_COUNT = 6000;
/** Float32 storage of the packed origins and footprints rounds a little, so touching boxes may overlap by this much. */
const OVERLAP_EPS_M = 1e-6;
const PROFILE_TOTAL = PEOPLE.profiles.length;

describe('people data', () => {
  it('parses with 30 recipes in id order', () => {
    expect(PEOPLE.recipes).toHaveLength(RECIPE_COUNT);
    expect(PEOPLE.recipes.map((r) => r.id)).toEqual(Array.from({ length: RECIPE_COUNT }, (_, i) => i + 1));
  });

  it('rejects a recipe weight above 1000', () => {
    const bad = structuredClone(peopleJson);
    const first = bad.recipes[0];
    if (!first) throw new Error('no recipes in people.json');
    first.weights[0] = 1001;
    expect(peopleSchema.safeParse(bad).success).toBe(false);
  });
});

describe('pickRecipe', () => {
  it('returns the same recipe on repeat calls', () => {
    for (let seed = 0; seed < 50; seed++) {
      for (let profile = 0; profile < PROFILE_TOTAL; profile++) {
        expect(pickRecipe(profile, seed, 3)).toBe(pickRecipe(profile, seed, 3));
      }
    }
  });

  it('only returns recipes with weight above zero for the profile', () => {
    for (let profile = 0; profile < PROFILE_TOTAL; profile++) {
      for (let seed = 0; seed < SEED_COUNT; seed++) {
        const recipe = pickRecipe(profile, seed, 0);
        expect(PEOPLE.recipes[recipe]?.weights[profile] ?? 0).toBeGreaterThan(0);
      }
    }
  });

  it('returns a child recipe for family at least once', () => {
    let child = false;
    for (let seed = 0; seed < SEED_COUNT; seed++) {
      const recipe = pickRecipe(2, seed, 0);
      if (recipe === 21 || recipe === 22) child = true;
    }
    expect(child).toBe(true);
  });

  it('clamps an unknown profile to profile 0', () => {
    expect(pickRecipe(99, 12345, 0)).toBe(pickRecipe(0, 12345, 0));
    expect(pickRecipe(-1, 12345, 0)).toBe(pickRecipe(0, 12345, 0));
  });
});

describe('memberHash', () => {
  it('differs between member 0 and member 1 for seed 12345', () => {
    expect(memberHash(12345, 0)).not.toBe(memberHash(12345, 1));
  });

  it('returns a uint32', () => {
    const h = memberHash(12345, 7);
    expect(Number.isInteger(h)).toBe(true);
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThanOrEqual(0xffffffff);
  });
});

function opsFor(recipe: (typeof PEOPLE.recipes)[number], frame: number, detail: number): ShapeOp[] {
  const out: ShapeOp[] = [];
  personOps(recipe, frame, detail, false, out);
  return out;
}

describe('personOps', () => {
  it('keeps every recipe inside the sprite cell at all frames and details', () => {
    const half = PEOPLE.cellM / 2;
    for (const recipe of PEOPLE.recipes) {
      for (let frame = 0; frame <= 3; frame++) {
        for (let detail = 0; detail <= 2; detail++) {
          const ops = opsFor(recipe, frame, detail);
          expect(ops.length, `recipe ${recipe.id} frame ${frame} detail ${detail}`).toBeGreaterThan(0);
          const b = opsBounds(ops);
          const ok = b.minX >= -half && b.maxX <= half && b.minY >= -half && b.maxY <= half;
          expect(ok, `recipe ${recipe.id} frame ${frame} detail ${detail} bounds ${JSON.stringify(b)}`).toBe(true);
        }
      }
    }
  });

  it('gives fewer ops at detail 0 than at detail 2', () => {
    for (const recipe of PEOPLE.recipes) {
      expect(opsFor(recipe, 0, 0).length).toBeLessThan(opsFor(recipe, 0, 2).length);
    }
  });

  it('changes the figure between gait frames 0 and 1', () => {
    const recipe = PEOPLE.recipes[0];
    if (!recipe) throw new Error('no recipes in people.json');
    expect(JSON.stringify(opsFor(recipe, 0, 2))).not.toBe(JSON.stringify(opsFor(recipe, 1, 2)));
  });

  it('returns equal ops on repeat calls', () => {
    const recipe = PEOPLE.recipes[0];
    if (!recipe) throw new Error('no recipes in people.json');
    expect(opsFor(recipe, 1, 2)).toEqual(opsFor(recipe, 1, 2));
  });
});

describe('packGroup', () => {
  const PACK_SEEDS = 300;
  /** Plus or minus 1 m, the half of the 2 m queue cell that a group may use. */
  const EXTENT_M = 1;
  const MAX_SIZE = 6;
  const outX = new Float32Array(256);
  const outY = new Float32Array(256);
  const outRecipe = new Uint8Array(256);
  const fp = new Float32Array(4);

  /** True when a box lies within plus or minus the cell half. */
  function inside(l: number, b: number, r: number, t: number): boolean {
    return l >= -EXTENT_M && b >= -EXTENT_M && r <= EXTENT_M && t <= EXTENT_M;
  }

  /** Grown box of a placed member in block meters: left, bottom, right, top. */
  function boxOf(i: number): [number, number, number, number] {
    recipeFootprint(outRecipe[i]!, fp);
    return [outX[i]! + fp[0]! - PACK_MARGIN_M, outY[i]! + fp[1]! - PACK_MARGIN_M, outX[i]! + fp[2]! + PACK_MARGIN_M, outY[i]! + fp[3]! + PACK_MARGIN_M];
  }

  it.each([
    ['packGroup', packGroup],
    ['packFile', packFile],
  ])('%s places at least one member and keeps the grown boxes disjoint and inside the cell', (_name, pack) => {
    for (let profile = 0; profile < PROFILE_TOTAL; profile++) {
      for (let seed = 0; seed < PACK_SEEDS; seed++) {
        for (let size = 1; size <= MAX_SIZE; size++) {
          const placed = pack(profile, seed, size, outX, outY, outRecipe);
          const label = `profile ${profile} seed ${seed} size ${size}`;
          expect(placed, label).toBeGreaterThanOrEqual(1);
          const boxes = Array.from({ length: placed }, (_, i) => boxOf(i));
          for (const [l, b, r, t] of boxes) {
            expect(inside(l, b, r, t), label).toBe(true);
            // A quarter turn of the block swaps the axes of every box, so the turned box must fit the same limit.
            expect(inside(b, l, t, r), label).toBe(true);
          }
          for (let i = 0; i < placed; i++) {
            for (let j = i + 1; j < placed; j++) {
              const [li, bi, ri, ti] = boxes[i]!;
              const [lj, bj, rj, tj] = boxes[j]!;
              const overlapX = Math.min(ri, rj) - Math.max(li, lj);
              const overlapY = Math.min(ti, tj) - Math.max(bi, bj);
              expect(overlapX <= OVERLAP_EPS_M || overlapY <= OVERLAP_EPS_M, label).toBe(true);
            }
          }
        }
      }
    }
  });

  it('returns the same layout on a second call', () => {
    const bx = new Float32Array(256);
    const by = new Float32Array(256);
    const br = new Uint8Array(256);
    for (let profile = 0; profile < PROFILE_TOTAL; profile++) {
      for (let seed = 0; seed < PACK_SEEDS; seed++) {
        const first = packGroup(profile, seed, MAX_SIZE, outX, outY, outRecipe);
        const xs = Array.from(outX.subarray(0, first));
        const ys = Array.from(outY.subarray(0, first));
        const rs = Array.from(outRecipe.subarray(0, first));
        const second = packGroup(profile, seed, MAX_SIZE, bx, by, br);
        expect(second).toBe(first);
        expect(Array.from(bx.subarray(0, second))).toEqual(xs);
        expect(Array.from(by.subarray(0, second))).toEqual(ys);
        expect(Array.from(br.subarray(0, second))).toEqual(rs);
      }
    }
  });
});

describe('peopleTierForZoom', () => {
  it('picks the highest tier whose minZoom is at or below the zoom', () => {
    expect(peopleTierForZoom(3.9)).toBe(-1);
    expect(peopleTierForZoom(4)).toBe(0);
    expect(peopleTierForZoom(8)).toBe(1);
    expect(peopleTierForZoom(24)).toBe(2);
    expect(peopleTierForZoom(40)).toBe(2);
  });
});

describe('PeopleSelection', () => {
  const n = 5;
  const x = Float32Array.from([3, 1, 2, 1, 9]);
  const y = Float32Array.from([0, 0, 0, 0, 0]);
  const size = Uint8Array.from([2, 2, 2, 2, 2]);

  it('keeps snapshot order under the cap', () => {
    const sel = new PeopleSelection();
    const count = sel.select(x, y, size, n, 0, 0, 100);
    expect(count).toBe(n);
    expect(Array.from(sel.order.subarray(0, count))).toEqual([0, 1, 2, 3, 4]);
  });

  it('sorts nearest first over the cap and keeps the figure sum within it', () => {
    const sel = new PeopleSelection();
    const count = sel.select(x, y, size, n, 0, 0, 6);
    expect(count).toBe(3);
    const drawn = Array.from(sel.order.subarray(0, count));
    expect(drawn).toEqual([1, 3, 2]);
    const figures = drawn.reduce((sum, i) => sum + (size[i] ?? 0), 0);
    expect(figures).toBeLessThanOrEqual(6);
  });

  it('orders equal distances by index and repeats the same order', () => {
    const sel = new PeopleSelection();
    const first = sel.select(x, y, size, n, 0, 0, 4);
    const a = Array.from(sel.order.subarray(0, first));
    const second = sel.select(x, y, size, n, 0, 0, 4);
    expect(a).toEqual([1, 3]);
    expect(Array.from(sel.order.subarray(0, second))).toEqual(a);
  });
});

function makeSnapshot(tick: number, samples: { id: number; x: number; y: number }[]): SnapshotViews {
  const views = createSnapshotViews(createSnapshotBuffer());
  views.header[SnapHeader.Tick] = tick;
  views.header[SnapHeader.PeopleCount] = samples.length;
  samples.forEach((s, i) => {
    views.peopleId[i] = s.id;
    views.peopleX[i] = s.x;
    views.peopleY[i] = s.y;
  });
  return views;
}

describe('people motion', () => {
  it('blends a matched sample by alpha', () => {
    const prev = makeSnapshot(10, [{ id: 7, x: 0, y: 0 }]);
    const curr = makeSnapshot(11, [{ id: 7, x: 1, y: 2 }]);
    const motion = new PeopleMotion();
    motion.index(prev);
    const out = new Float32Array(2);
    motion.position(curr, 0, 0.25, out);
    expect(out[0]).toBeCloseTo(0.25, 6);
    expect(out[1]).toBeCloseTo(0.5, 6);
  });

  it('returns the current position for an unmatched id', () => {
    const prev = makeSnapshot(10, [{ id: 7, x: 0, y: 0 }]);
    const curr = makeSnapshot(11, [{ id: 8, x: 1, y: 2 }]);
    const motion = new PeopleMotion();
    motion.index(prev);
    const out = new Float32Array(2);
    motion.position(curr, 0, 0.25, out);
    expect(out[0]).toBe(1);
    expect(out[1]).toBe(2);
  });

  it('returns the current position for a 7 m jump', () => {
    const prev = makeSnapshot(10, [{ id: 7, x: 0, y: 0 }]);
    const curr = makeSnapshot(11, [{ id: 7, x: 7, y: 0 }]);
    const motion = new PeopleMotion();
    motion.index(prev);
    const out = new Float32Array(2);
    motion.position(curr, 0, 0.25, out);
    expect(out[0]).toBe(7);
    expect(out[1]).toBe(0);
  });

  it('returns the current position when no previous snapshot is indexed', () => {
    const curr = makeSnapshot(11, [{ id: 7, x: 3, y: 4 }]);
    const motion = new PeopleMotion();
    motion.index(null);
    const out = new Float32Array(2);
    motion.position(curr, 0, 0.5, out);
    expect(out[0]).toBe(3);
    expect(out[1]).toBe(4);
  });

  it('keeps the match after the same snapshot is indexed again', () => {
    const prev = makeSnapshot(10, [{ id: 7, x: 0, y: 0 }]);
    const curr = makeSnapshot(11, [{ id: 7, x: 2, y: 0 }]);
    const motion = new PeopleMotion();
    motion.index(prev);
    motion.index(prev);
    const out = new Float32Array(2);
    motion.position(curr, 0, 0.5, out);
    expect(out[0]).toBeCloseTo(1, 6);
  });
});

describe('people walk frame', () => {
  it('holds the figure frame for a non walking mode', () => {
    const motion = new PeopleMotion();
    expect(motion.walkFrame(PEOPLE_MODE.Queued, 12.3, 0, 5, 2)).toBe(FIGURE_FRAME);
    expect(motion.walkFrame(PEOPLE_MODE.Dwelling, 12.3, 0, 5, 2)).toBe(FIGURE_FRAME);
  });

  it('steps through frames 0 to 3 while walking', () => {
    const motion = new PeopleMotion();
    const frames = new Set<number>();
    for (let t = 0; t < 40; t++) frames.add(motion.walkFrame(PEOPLE_MODE.Walking, t * 0.1, 1, 0, 0));
    expect([...frames].sort()).toEqual([0, 1, 2, 3]);
  });

  it('uses only seed and member for a profile out of range', () => {
    const motion = new PeopleMotion();
    expect(motion.walkFrame(PEOPLE_MODE.Walking, 50, 20, 4, 1)).toBe((1 + 0) & 3);
  });
});

describe('staff figures', () => {
  it('picks the staff row of a role from its sprite ids', () => {
    for (let seed = 0; seed < 50; seed++) {
      expect([30, 31]).toContain(staffRecipe(1, seed));
      expect(staffRecipe(0, seed)).toBe(34);
      expect(staffRecipe(9, seed)).toBe(34);
    }
  });

  it('packs one staff figure centred on its footprint', () => {
    const x = new Float32Array(256);
    const y = new Float32Array(256);
    const recipe = new Uint8Array(256);
    const fp = new Float32Array(4);
    expect(packGroup(STAFF_PROFILE_BASE + 2, 7, 1, x, y, recipe)).toBe(1);
    expect(recipe[0]).toBe(33);
    recipeFootprint(33, fp);
    expect(x[0]! + (fp[0]! + fp[2]!) / 2).toBeCloseTo(0, 5);
    expect(y[0]! + (fp[1]! + fp[3]!) / 2).toBeCloseTo(0, 5);
  });

  it('steps the gait of a walking staff entry with time', () => {
    const motion = new PeopleMotion();
    const frames = new Set<number>();
    for (let t = 0; t < 40; t++) frames.add(motion.walkFrame(PEOPLE_MODE.Walking, t * 0.1, STAFF_PROFILE_BASE, 0, 0));
    expect(frames.size).toBe(4);
  });
});

describe('arrival people sample (T20)', () => {
  const A320 = AIRCRAFT.findIndex((a) => a.id === 'a320neo');

  /** Logical cell of a world point of grid 0, from the corner positions of its cells. */
  function logicalCell(sim: Sim, x: number, y: number): { lx: number; ly: number } {
    const g = sim.business.grids[0]!;
    const o = cornerWorld(g, 0, 0);
    const ex = cornerWorld(g, 1, 0);
    const ey = cornerWorld(g, 0, 1);
    const ax = ex.x - o.x;
    const ay = ex.y - o.y;
    const bx = ey.x - o.x;
    const by = ey.y - o.y;
    const det = ax * by - ay * bx;
    const dx = x - o.x;
    const dy = y - o.y;
    return { lx: Math.floor((dx * by - dy * bx) / det), ly: Math.floor((ax * dy - ay * dx) / det) };
  }

  it('shows arrival walkers, claim dwellers and immigration queues, on distinct cells, and repeats a sample', () => {
    const sim = ownedSim();
    sim.cash = 1_000_000_000;
    buildTestAirport(sim, { standsPerRow: 8 });
    expect(buildArrivalTerminal(sim, { carousel: true, customs: true })).toEqual([]);
    const market = sim.business.market;
    const dest = market.destinations.find((d) => d.international)!;
    market.series.push({ id: 9001, airline: 0, dest: dest.id, typeIdx: A320, days: 127, winMin: 0, startDay: 0, endDay: 100, standId: -1, minute: -1, turnMin: 30 });
    const t = sim.traffic;
    const f = t.scheduleArrival(A320, t.nowTick + 1, 0, t.turnaroundTicks(A320), 0, 0, 9001);
    t.fStand[f] = sim.airfield.data.stands[0]!.id;
    const g = sim.business.grids[0]!;
    const wg = sim.business.walkGraphs[0]!;
    const co = sim.journeys;
    const views = createSnapshotViews(createSnapshotBuffer());
    const again = createSnapshotViews(createSnapshotBuffer());
    let walkIntl = false;
    let walkPublic = false;
    let dwellClaim = false;
    let queuedPassport = false;
    // Passengers standing (not walking, not seated) in the previous two samples, by passenger slot.
    let stood = new Set<number>();
    let stoodBefore = new Set<number>();
    let stands = new Set<number>();
    for (let tick = 0; tick < 12000; tick++) {
      sim.step();
      if (tick % 20 !== 0 || co.arrActive === 0) continue;
      co.writeSample(views);
      const n = views.header[SnapHeader.PeopleCount]!;
      for (let i = 0; i < n; i++) {
        const { lx, ly } = logicalCell(sim, views.peopleX[i]!, views.peopleY[i]!);
        const cell = cellIndex(g, lx, ly);
        // Passengers that have stood since the last sample keep apart; seated ones sit side by side and walkers pass
        // each other, and a passenger who just arrived (two samples or fewer) may still be stepping clear of a neighbour,
        // as single passengers end a walk on the same spot without a group to space them.
        const standing = (k: number): boolean => views.peopleMode[k] !== PEOPLE_MODE.Walking && views.peopleMode[k] !== PEOPLE_MODE.Seated;
        if (standing(i)) stands.add(views.peopleId[i]!);
        if (standing(i) && stood.has(views.peopleId[i]!) && stoodBefore.has(views.peopleId[i]!)) {
          for (let j = 0; j < i; j++) {
            if (!standing(j) || !stood.has(views.peopleId[j]!) || !stoodBefore.has(views.peopleId[j]!)) continue;
            const d = Math.hypot(views.peopleX[i]! - views.peopleX[j]!, views.peopleY[i]! - views.peopleY[j]!);
            expect(d, `entries ${i} and ${j} at ${lx},${ly}`).toBeGreaterThanOrEqual(0.5);
          }
        }
        expect(views.peopleSize[i]).toBe(1);
        const c = views.peopleId[i]!;
        const st = co.stage[c]!;
        if (!arrivalStage(st)) continue;
        const zone = wg.effective[cell]!;
        if (views.peopleMode[i] === PEOPLE_MODE.Walking && zone === ZONE.International) walkIntl = true;
        if (views.peopleMode[i] === PEOPLE_MODE.Walking && zone === ZONE.Public) walkPublic = true;
        if (views.peopleMode[i] === PEOPLE_MODE.Dwelling && st === Stage.Claim && Math.hypot(lx - 56, ly - 44) <= 8) dwellClaim = true;
        if (views.peopleMode[i] === PEOPLE_MODE.Queued && st === Stage.Immigration && Math.hypot(lx - 72, ly - 52) <= 6) queuedPassport = true;
      }
      stoodBefore = stood;
      stood = stands;
      stands = new Set<number>();
      co.writeSample(again);
      expect(again.header[SnapHeader.PeopleCount]).toBe(n);
      expect(Array.from(again.peopleX.subarray(0, n))).toEqual(Array.from(views.peopleX.subarray(0, n)));
      expect(Array.from(again.peopleY.subarray(0, n))).toEqual(Array.from(views.peopleY.subarray(0, n)));
      expect(Array.from(again.peopleMode.subarray(0, n))).toEqual(Array.from(views.peopleMode.subarray(0, n)));
      expect(Array.from(again.peopleId.subarray(0, n))).toEqual(Array.from(views.peopleId.subarray(0, n)));
      if (walkIntl && walkPublic && dwellClaim && queuedPassport) break;
    }
    expect(walkIntl).toBe(true);
    expect(walkPublic).toBe(true);
    expect(dwellClaim).toBe(true);
    expect(queuedPassport).toBe(true);
  }, 60000);
});

describe('people sample reserves (BUG1)', () => {
  it('leaves the staff and crew shares out of the passenger cap', () => {
    expect(PROFILES.sampleCap + STAFF.sampleCap + STAFF.crewSampleCap).toBeLessThanOrEqual(SNAPSHOT_PEOPLE_CAPACITY);
  });
});
