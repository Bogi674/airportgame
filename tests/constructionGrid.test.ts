import { describe, expect, it } from 'vitest';
import { AIRFIELD } from '@data/index';
import { airfieldCodesSchema } from '../src/data/schemas';
import airfieldCodesJson from '../src/data/airfield_codes.json';
import type { Pt } from '@shared/geom';
import { EMPTY_AIRFIELD, type AirfieldPayload, type Apron, type Runway, type Taxiway } from '@shared/airfield';
import { alignedOrigin, apronGrid, gridAt, gridById, gridLabel, gridPoint, gridsFor, snapToGrid, terminalGrids } from '@shared/constructionGrid';
import { cornerWorld, newGrid } from '@shared/terminalOps';
import type { TerminalGrid } from '@shared/business';
import { buildTestAirport, ownedSim, run } from './helpers';

/** Asserts a point to a thousandth of a meter. */
function expectPt(p: Pt, x: number, y: number): void {
  expect(p.x).toBeCloseTo(x, 3);
  expect(p.y).toBeCloseTo(y, 3);
}

/** A runway at heading 37, so no snapped coordinate can be a round number. */
function rotatedRunway(): Runway {
  const hd = 37;
  const ux = Math.sin((hd * Math.PI) / 180);
  const uy = -Math.cos((hd * Math.PI) / 180);
  return {
    id: 1,
    cost: 0,
    x1: 1200.5,
    y1: 3000.25,
    x2: 1200.5 + 1000 * ux,
    y2: 3000.25 + 1000 * uy,
    headingDeg: hd,
    lengthM: 1000,
    widthM: 45,
    shoulderM: 7.5,
    code: 'C',
    approach: 'precision',
    surface: 'asphalt',
    pcr: 80,
    condition: 1,
    nameA: '04',
    nameB: '22',
  };
}

function taxiway(id: number, points: Pt[]): Taxiway {
  return {
    id,
    cost: 0,
    kind: 'taxiway',
    points,
    code: 'C',
    widthM: 25,
    surface: 'asphalt',
    pcr: 80,
    condition: 1,
    oneWay: false,
    closed: false,
    userMaxCode: 'C',
    maxCode: 'C',
    speedKmh: 30,
    name: 'T',
  };
}

/** The rotated runway plus a taxiway that runs east for 100 m, then bends south east for 70.7 m. */
function airfield(version = 7): AirfieldPayload {
  const bent = taxiway(4, [{ x: 1000, y: 2000 }, { x: 1100, y: 2000 }, { x: 1150, y: 2050 }]);
  return { ...EMPTY_AIRFIELD, version, runways: [rotatedRunway()], taxiways: [bent] };
}

describe('construction grid data', () => {
  it('has a 2 m minor and a 10 m major spacing', () => {
    expect(AIRFIELD.constructionGrid.spacingMinorM).toBe(2);
    expect(AIRFIELD.constructionGrid.spacingMajorM).toBe(10);
  });

  it('offers a grid within 60 m of its object', () => {
    expect(AIRFIELD.constructionGrid.showWithinM).toBe(60);
  });

  it('rejects a major spacing that is not a multiple of the minor one', () => {
    const bad = structuredClone(airfieldCodesJson) as typeof airfieldCodesJson;
    bad.constructionGrid.spacingMajorM = 7;
    expect(airfieldCodesSchema.safeParse(bad).success).toBe(false);
  });
});

describe('gridsFor', () => {
  it('returns no grids for an empty airfield', () => {
    expect(gridsFor(EMPTY_AIRFIELD)).toEqual([]);
  });

  it('gives a runway one grid at threshold A, along its heading', () => {
    const g = gridsFor(airfield())[0];
    expect(g.id).toBe('runway:1');
    expect(g.kind).toBe('runway');
    expectPt(g.origin, 1200.5, 3000.25);
    expect(g.headingDeg).toBe(37);
    expect(g.lengthM).toBe(1000);
    expect(g.spacingMinorM).toBe(2);
    expect(g.spacingMajorM).toBe(10);
    expect(g.ax).toBeCloseTo(0.601815, 6);
    expect(g.ay).toBeCloseTo(-0.798636, 6);
  });

  it('gives a bent taxiway one grid per segment, in order, each along its own segment', () => {
    const grids = gridsFor(airfield());
    expect(grids.map((g) => g.id)).toEqual(['runway:1', 'taxi:4:0', 'taxi:4:1']);
    const [, east, bend] = grids;
    expectPt(east.origin, 1000, 2000);
    expect(east.headingDeg).toBe(90);
    expect(east.lengthM).toBeCloseTo(100, 6);
    expectPt(bend.origin, 1100, 2000);
    expect(bend.headingDeg).toBe(135);
    expect(bend.lengthM).toBeCloseTo(70.710678, 5);
  });

  it('keeps the across axis square to the along axis, to the left of travel', () => {
    for (const g of gridsFor(airfield())) {
      expect(g.ax * g.cx + g.ay * g.cy).toBeCloseTo(0, 12);
      expect(Math.hypot(g.cx, g.cy)).toBeCloseTo(1, 12);
      // Left of travel is (ay, -ax), the same side runwayFrame calls positive lateral.
      expect(g.cx).toBeCloseTo(g.ay, 12);
      expect(g.cy).toBeCloseTo(-g.ax, 12);
    }
  });

  it('skips a zero length taxiway segment but keeps the segment numbering', () => {
    const t = taxiway(9, [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 30, y: 0 }]);
    const grids = gridsFor({ ...EMPTY_AIRFIELD, version: 1, taxiways: [t] });
    expect(grids.map((g) => g.id)).toEqual(['taxi:9:1']);
  });

  it('returns the same array while the version is unchanged and a new one after it bumps', () => {
    const af = airfield();
    const first = gridsFor(af);
    expect(gridsFor(af)).toBe(first);
    af.version = 8;
    const second = gridsFor(af);
    expect(second).not.toBe(first);
    expect(second.map((g) => g.id)).toEqual(first.map((g) => g.id));
  });

  it('is deterministic: two builds from equal input are equal', () => {
    expect(gridsFor(airfield())).toEqual(gridsFor(airfield()));
  });

  it('follows a real airport built by commands', () => {
    const sim = ownedSim();
    expect(gridsFor(sim.airfield.data)).toEqual([]);
    run(sim, { type: 'buildRunway', x: 3000, y: 5000, headingDeg: 90, lengthM: 2000, code: 'C', approach: 'visual', surface: 'asphalt', tier: 2 });
    const one = gridsFor(sim.airfield.data);
    expect(one.map((g) => g.id)).toEqual(['runway:1']);
    expectPt(one[0].origin, 3000, 5000);
    buildTestAirport(ownedSim());
    const sim2 = ownedSim();
    buildTestAirport(sim2);
    const af = sim2.airfield.data;
    const segments = af.taxiways.reduce((n, t) => n + t.points.length - 1, 0);
    const all = gridsFor(af);
    expect(all.length).toBe(af.runways.length + segments + af.aprons.length);
    expect(new Set(all.map((g) => g.id)).size).toBe(all.length);
  });
});

describe('snapToGrid', () => {
  it('snaps points to the nodes of a runway grid at heading 37', () => {
    const g = gridsFor(airfield())[0];
    const a = snapToGrid({ x: 1223.5, y: 3037.5 }, g);
    expectPt(a.p, 1222.8164, 3037.1008);
    expect([a.i, a.j]).toEqual([-8, -20]);
    expect(a.snapped).toBe(true);
    expect(a.gridId).toBe('runway:1');
    expect(a.headingDeg).toBe(37);
    const b = snapToGrid({ x: 1185.5, y: 2972.75 }, g);
    expectPt(b.p, 1185.36, 2973.8156);
    expect([b.i, b.j]).toEqual([6, 14]);
    const c = snapToGrid({ x: 1255.5, y: 3042.25 }, g);
    expectPt(c.p, 1256.4045, 3042.3771);
    expect([c.i, c.j]).toEqual([0, -35]);
  });

  it('leaves a point that is already on a node where it is', () => {
    const g = gridsFor(airfield())[0];
    const r = snapToGrid({ x: 1200.5, y: 3000.25 }, g);
    expectPt(r.p, 1200.5, 3000.25);
    expect([r.i, r.j]).toEqual([0, 0]);
    expect(r.snapped).toBe(false);
    expect(r.major).toBe(true);
  });

  it('snaps to a node within the diagonal of one cell', () => {
    const g = gridsFor(airfield())[0];
    const p = { x: 1201.4, y: 3001.1 };
    const r = snapToGrid(p, g);
    expectPt(r.p, 1202.0973, 3001.4536);
    expect([r.i, r.j]).toEqual([0, -1]);
    expect(Math.hypot(r.p.x - p.x, r.p.y - p.y)).toBeLessThanOrEqual(Math.SQRT2);
  });

  it('snaps on an axis aligned taxiway segment to even meters from its start', () => {
    const east = gridsFor(airfield())[1];
    const a = snapToGrid({ x: 1043.2, y: 2005.1 }, east);
    expectPt(a.p, 1044, 2006);
    expect([a.i, a.j]).toEqual([22, -3]);
    const b = snapToGrid({ x: 1043.9, y: 1996.9 }, east);
    expectPt(b.p, 1044, 1996);
    expect([b.i, b.j]).toEqual([22, 2]);
  });

  it('snaps the same point differently on the two segments of a bend', () => {
    const [, east, bend] = gridsFor(airfield());
    const p = { x: 1130, y: 2030.7 };
    const onEast = snapToGrid(p, east);
    expectPt(onEast.p, 1130, 2030);
    expect(onEast.headingDeg).toBe(90);
    const onBend = snapToGrid(p, bend);
    expectPt(onBend.p, 1129.6985, 2029.6985);
    expect([onBend.i, onBend.j]).toEqual([21, 0]);
    expect(onBend.headingDeg).toBe(135);
    const behind = snapToGrid({ x: 1120.3, y: 1991 }, bend);
    expectPt(behind.p, 1119.799, 1991.5147);
    expect([behind.i, behind.j]).toEqual([4, 10]);
  });

  it('marks every fifth node in both directions as a major node', () => {
    const east = gridsFor(airfield())[1];
    expect(snapToGrid({ x: 1004, y: 2000 }, east).major).toBe(false);
    expect(snapToGrid({ x: 1010, y: 2000 }, east).major).toBe(true);
    expect(snapToGrid({ x: 1010, y: 2004 }, east).major).toBe(false);
    const both = snapToGrid({ x: 1010, y: 2010 }, east);
    expect([both.i, both.j, both.major]).toEqual([5, -5, true]);
  });

  it('keeps a node identity stable: the same cell gives the same indexes and point', () => {
    const g = gridsFor(airfield())[0];
    const first = snapToGrid({ x: 1223.5, y: 3037.5 }, g);
    const again = snapToGrid({ x: 1222.9, y: 3037.0 }, gridsFor(airfield())[0]);
    expect([again.i, again.j]).toEqual([first.i, first.j]);
    expectPt(again.p, first.p.x, first.p.y);
  });

  it('gridPoint is the inverse of the indexes snapToGrid returns', () => {
    const g = gridsFor(airfield())[0];
    const r = snapToGrid({ x: 1255.5, y: 3042.25 }, g);
    expectPt(gridPoint(g, r.i, r.j), r.p.x, r.p.y);
    expectPt(gridPoint(g, 0, 0), 1200.5, 3000.25);
    expectPt(gridPoint(g, 5, 0), 1200.5 + 10 * g.ax, 3000.25 + 10 * g.ay);
  });

  it('never returns a negative zero for an index', () => {
    const east = gridsFor(airfield())[1];
    const r = snapToGrid({ x: 1000.4, y: 2000.4 }, east);
    expect(Object.is(r.i, 0)).toBe(true);
    expect(Object.is(r.j, 0)).toBe(true);
  });
});

describe('gridById', () => {
  it('finds a grid by its stable id and returns null for an id that is gone', () => {
    const af = airfield();
    expect(gridById(af, 'taxi:4:1')).toBe(gridsFor(af)[2]);
    expect(gridById(af, 'taxi:4:2')).toBeNull();
    expect(gridById(EMPTY_AIRFIELD, 'runway:1')).toBeNull();
  });
});

describe('gridLabel', () => {
  it('names a runway grid by its designator pair', () => {
    expect(gridLabel(gridsFor(airfield())[0], airfield())).toEqual({ name: '04/22', segment: null });
  });

  it('names a taxiway grid by its name and one based segment number', () => {
    const grids = gridsFor(airfield());
    expect(gridLabel(grids[1], airfield())).toEqual({ name: 'T', segment: 1 });
    expect(gridLabel(grids[2], airfield())).toEqual({ name: 'T', segment: 2 });
  });

  it('drops the segment number for a taxiway with a single straight run', () => {
    const t = taxiway(5, [{ x: 0, y: 0 }, { x: 30, y: 0 }]);
    const af = { ...EMPTY_AIRFIELD, version: 1, taxiways: [t] };
    expect(gridLabel(gridsFor(af)[0], af)).toEqual({ name: 'T', segment: null });
  });

  it('falls back to the object id when a name is empty', () => {
    const bare = rotatedRunway();
    bare.nameA = '';
    bare.nameB = '';
    const af = { ...EMPTY_AIRFIELD, version: 1, runways: [bare] };
    expect(gridLabel(gridsFor(af)[0], af)).toEqual({ name: '#1', segment: null });
    const nameless = taxiway(6, [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 60 }]);
    nameless.name = '';
    const af2 = { ...EMPTY_AIRFIELD, version: 1, taxiways: [nameless] };
    expect(gridLabel(gridsFor(af2)[0], af2)).toEqual({ name: '#6', segment: 1 });
  });
});

function apron(id: number, polygon: Pt[], name?: string): Apron {
  return { id, cost: 0, polygon, name, surface: 'asphalt', pcr: 80, condition: 1 } as Apron;
}

/** A w by h rectangle rotated by deg degrees about (x, y), first edge of length w. */
function rotatedRect(x: number, y: number, w: number, h: number, deg: number): Pt[] {
  const c = Math.cos((deg * Math.PI) / 180);
  const s = Math.sin((deg * Math.PI) / 180);
  return [[0, 0], [w, 0], [w, h], [0, h]].map(([u, v]) => ({ x: x + u * c - v * s, y: y + u * s + v * c }));
}

describe('apron grid', () => {
  it('picks the 100 m edge of a rotated rectangle', () => {
    const g = apronGrid(apron(3, rotatedRect(500, 700, 100, 40, 30)));
    expect(g).not.toBeNull();
    if (!g) return;
    expect(g.id).toBe('apron:3');
    expect(g.kind).toBe('apron');
    expect(g.lengthM).toBeCloseTo(100, 6);
    expectPt(g.origin, 500, 700);
    expect(g.headingDeg).toBe(120);
    expect(g.cx).toBeCloseTo(g.ay, 12);
    expect(g.cy).toBeCloseTo(-g.ax, 12);
  });

  it('picks the longest edge of an L shape, closing edge included', () => {
    const l: Pt[] = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 50 }, { x: 0, y: 50 }];
    const g = apronGrid(apron(1, l));
    expect(g?.lengthM).toBeCloseTo(50, 6);
    expectPt(g?.origin ?? { x: 0, y: 0 }, 0, 50);
    expect(g?.headingDeg).toBe(0);
  });

  it('keeps the first edge on a tie and returns null for a degenerate ring', () => {
    const sq: Pt[] = [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }];
    expectPt(apronGrid(apron(1, sq))?.origin ?? { x: -1, y: -1 }, 0, 0);
    expect(apronGrid(apron(2, [{ x: 5, y: 5 }, { x: 5, y: 5 }]))).toBeNull();
  });

  it('lists runways, taxiway segments, then aprons', () => {
    const af = { ...airfield(), aprons: [apron(2, rotatedRect(0, 0, 60, 30, 0)), apron(1, rotatedRect(0, 100, 60, 30, 0))] };
    expect(gridsFor(af).map((g) => g.id)).toEqual(['runway:1', 'taxi:4:0', 'taxi:4:1', 'apron:2', 'apron:1']);
  });

  it('does not change alignedOrigin', () => {
    const base = airfield();
    const center = { x: 1050, y: 2000 };
    const without = alignedOrigin(base, 1041, 2003, 1, 0, center);
    const withApron = alignedOrigin({ ...base, aprons: [apron(9, rotatedRect(1040, 2002, 100, 40, 0))] } as AirfieldPayload, 1041, 2003, 1, 0, center);
    expect(without).not.toBeNull();
    expect(withApron).toEqual(without);
  });

  it('labels an apron by its name, or by id when it has none', () => {
    const af = { ...EMPTY_AIRFIELD, version: 1, aprons: [apron(7, rotatedRect(0, 0, 60, 30, 0), 'North'), apron(8, rotatedRect(0, 100, 60, 30, 0))] };
    const [named, bare] = gridsFor(af);
    expect(gridLabel(named, af)).toEqual({ name: 'North', segment: null });
    expect(gridLabel(bare, af)).toEqual({ name: '#8', segment: null });
    expect(gridLabel(named, EMPTY_AIRFIELD)).toEqual({ name: '#7', segment: null });
  });
});

describe('gridAt', () => {
  const ring = rotatedRect(0, 0, 100, 100, 0);
  const hole = rotatedRect(60, 60, 20, 20, 0);
  const withApron = (): AirfieldPayload => ({
    ...EMPTY_AIRFIELD,
    version: 1,
    taxiways: [taxiway(4, [{ x: 0, y: 20 }, { x: 100, y: 20 }])],
    aprons: [{ ...apron(5, ring), holes: [hole] }],
  });

  it('offers the apron grid inside the apron away from taxiways', () => {
    expect(gridAt(withApron(), { x: 30, y: 70 }, 4, null)?.id).toBe('apron:5');
  });

  it('prefers the taxiway grid on a taxiway crossing the apron', () => {
    expect(gridAt(withApron(), { x: 50, y: 22 }, 4, null)?.id).toBe('taxi:4:0');
  });

  it('offers the apron inside a hole and nothing far outside everything', () => {
    expect(gridAt(withApron(), { x: 70, y: 70 }, 4, null)?.id).toBe('apron:5');
    expect(gridAt(withApron(), { x: 500, y: 500 }, 4, null)).toBeNull();
  });

  it('keeps the kept grid while it is in reach', () => {
    const af = withApron();
    const apronG = gridsFor(af).find((g) => g.kind === 'apron') ?? null;
    expect(gridAt(af, { x: 50, y: 22 }, 4, apronG)?.id).toBe('apron:5');
    const taxiG = gridsFor(af).find((g) => g.kind === 'taxiway') ?? null;
    expect(gridAt(af, { x: 30, y: 70 }, 4, taxiG)?.id).toBe('taxi:4:0');
    expect(gridAt(af, { x: 30, y: 85 }, 4, taxiG)?.id).toBe('taxi:4:0');
    expect(gridAt(af, { x: 30, y: 120 }, 4, taxiG)?.id).toBe('apron:5');
  });
});

/** A one floor building of w by h cells at heading deg, every cell floor. */
function building(id: number, ox: number, oy: number, deg: number, x0: number, y0: number, w: number, h: number): TerminalGrid {
  const g = newGrid(id, ox, oy, deg);
  g.x0 = x0;
  g.y0 = y0;
  g.w = w;
  g.h = h;
  g.floor = new Uint8Array(w * h).fill(1);
  return g;
}

describe('strip bounds', () => {
  it('bounds a runway by its length and its pavement plus 60 m', () => {
    const g = gridsFor(airfield())[0];
    expect([g.alongMinM, g.alongMaxM]).toEqual([0, 1000]);
    expect(g.acrossMaxM).toBeCloseTo(45 / 2 + 7.5 + 60, 9);
    expect(g.acrossMinM).toBeCloseTo(-(45 / 2 + 7.5 + 60), 9);
  });

  it('bounds a taxiway segment by its length and half width plus 60 m', () => {
    const g = gridsFor(airfield())[1];
    expect([g.alongMinM, g.alongMaxM]).toEqual([0, 100]);
    expect(g.acrossMaxM).toBeCloseTo(72.5, 9);
    expect(g.acrossMinM).toBeCloseTo(-72.5, 9);
  });

  it('bounds an apron by its ring in the grid frame plus 60 m', () => {
    const g = apronGrid(apron(3, rotatedRect(500, 700, 100, 40, 30)));
    if (!g) throw new Error('no grid');
    expect(g.alongMinM).toBeCloseTo(-60, 6);
    expect(g.alongMaxM).toBeCloseTo(160, 6);
    // The ring leaves the first edge on the right of travel, so across is negative.
    expect(g.acrossMinM).toBeCloseTo(-100, 6);
    expect(g.acrossMaxM).toBeCloseTo(60, 6);
  });
});

describe('terminalGrids', () => {
  it('builds a heading 90 grid at the logical corner, with bounds in the grid frame', () => {
    const t = building(2, 300, 400, 90, 0, 0, 10, 5);
    const [g] = terminalGrids([t]);
    expect(g.id).toBe('terminal:2');
    expect(g.kind).toBe('terminal');
    expect(g.headingDeg).toBe(90);
    expectPt(g.origin, 300, 400);
    expect(g.ax).toBeCloseTo(1, 9);
    expect(g.ay).toBeCloseTo(0, 9);
    expect(g.cx).toBeCloseTo(0, 9);
    expect(g.cy).toBeCloseTo(-1, 9);
    expect(g.lengthM).toBe(20);
    expect([g.alongMinM, g.alongMaxM]).toEqual([-60, 80]);
    // Local y runs south at heading 90, opposite to the across axis.
    expect([g.acrossMinM, g.acrossMaxM]).toEqual([-70, 60]);
  });

  it('keeps cell corners on nodes at heading 30, with an offset block of cells', () => {
    const t = building(3, 1000.5, 2000.25, 30, 2, 1, 6, 4);
    const [g] = terminalGrids([t]);
    expect(g.headingDeg).toBe(30);
    expect(g.alongMinM).toBeCloseTo(4 - 60, 9);
    expect(g.alongMaxM).toBeCloseTo(16 + 60, 9);
    expect(g.acrossMinM).toBeCloseTo(-10 - 60, 9);
    expect(g.acrossMaxM).toBeCloseTo(-2 + 60, 9);
    const corner = cornerWorld(t, 5, 3);
    const s = snapToGrid(corner, g);
    expectPt(s.p, corner.x, corner.y);
    expect([s.i, s.j]).toEqual([5, -3]);
  });

  it('skips floors above ground and buildings without a floor cell', () => {
    const up = building(4, 0, 0, 0, 0, 0, 2, 2);
    up.level = 1;
    const bare = newGrid(5, 0, 0, 0);
    expect(terminalGrids([up, bare])).toEqual([]);
  });

  it('adds terminal grids after the aprons and caches by terminals identity', () => {
    const af = airfield();
    const terms = [building(2, 0, 0, 90, 0, 0, 4, 4)];
    const grids = gridsFor(af, terms);
    expect(grids.map((g) => g.id)).toEqual(['runway:1', 'taxi:4:0', 'taxi:4:1', 'terminal:2']);
    expect(gridsFor(af, terms)).toBe(grids);
    expect(gridsFor(af, [...terms])).not.toBe(grids);
    expect(gridById(af, 'terminal:2', terms)?.id).toBe('terminal:2');
    expect(gridLabel(grids[3], af)).toEqual({ name: '#2', segment: null });
  });

  it('does not change alignedOrigin', () => {
    const af = airfield();
    const center = { x: 1050, y: 2000 };
    const before = alignedOrigin(af, 1041, 2003, 1, 0, center);
    gridsFor(af, [building(2, 1040, 2002, 90, 0, 0, 20, 10)]);
    expect(alignedOrigin(af, 1041, 2003, 1, 0, center)).toEqual(before);
  });
});

describe('gridAt reach', () => {
  const af = (): AirfieldPayload => ({ ...EMPTY_AIRFIELD, version: 1, taxiways: [taxiway(4, [{ x: 0, y: 0 }, { x: 100, y: 0 }])] });

  it('takes a taxiway 50 m off its edge and not 70 m off', () => {
    expect(gridAt(af(), { x: 50, y: 12.5 + 50 }, 4, null)?.id).toBe('taxi:4:0');
    expect(gridAt(af(), { x: 50, y: 12.5 + 70 }, 4, null)).toBeNull();
  });

  it('takes the terminal grid near a building and inside it', () => {
    const terms = [building(2, 300, 300, 90, 0, 0, 10, 10)];
    expect(gridAt(af(), { x: 310, y: 310 }, 4, null, terms)?.id).toBe('terminal:2');
    expect(gridAt(af(), { x: 300 - 40, y: 310 }, 4, null, terms)?.id).toBe('terminal:2');
    expect(gridAt(af(), { x: 300 - 70, y: 310 }, 4, null, terms)).toBeNull();
  });

  it('keeps the kept grid at 55 m and drops it at 65 m', () => {
    const a = af();
    const kept = gridsFor(a)[0];
    expect(gridAt(a, { x: 50, y: 12.5 + 55 }, 4, kept)).toBe(kept);
    expect(gridAt(a, { x: 50, y: 12.5 + 65 }, 4, kept)).toBeNull();
  });
});
