import { FIXTURE_CATALOG } from '@data/index';
import { footprintOf, fixtureKey, TERMINAL_CELL_M, type FixtureKey, type TerminalGrid } from './business';
import { ACROSS, cellOf, ROT_STEP } from './terminalOps';
import type { MeterRect } from './openings';
import { TRAVELATOR_ASSETS } from './travelator';

/** Quarter turn of a kit sprite in degrees, clockwise on screen. */
export type KitTurn = 0 | 90 | 180 | 270;

/** Kit asset drawn for each terminal fixture. Belt, shops and atc keep block drawing: their kit footprint differs from the game footprint and sprites are never scaled. */
export const FIXTURE_ASSET: Partial<Record<FixtureKey, string>> = {
  kiosk: 'kiosk',
  bagDrop: 'bagDrop',
  seating: 'bench.beam3',
  toilet: 'washroom.wcStall',
  eGate: 'eGate',
  customs: 'customs',
};
/** Kit asset per level of a fixture with levels, index level minus 1 (T74 for the four leveled families). */
export const FIXTURE_LEVEL_ASSET: Partial<Record<FixtureKey, readonly string[]>> = {
  checkIn: ['checkIn.l1', 'checkIn.l2', 'checkIn.l3'],
  security: ['security.l1', 'security.l2', 'security.l3'],
  passport: ['passport.l1', 'passport.l2', 'passport.l3'],
  gateDesk: ['gateDesk.l1', 'gateDesk.l2', 'gateDesk.l3'],
  securityExit: ['securityExit.staffed', 'securityExit.auto', 'securityExit.revolving'],
  travelator: TRAVELATOR_ASSETS,
};
/**
 * Extra turn in degrees of a kit sprite whose people flow along its x axis. The security lane art flows left to right
 * along its 16 m length, while a game footprint flows against its across axis, so the art turns a further 270 degrees.
 * The travelator art runs its belts down its y axis, while its game footprint runs along, so it turns 270 degrees too.
 */
export const KIT_FLOW_TURN: Partial<Record<FixtureKey, KitTurn>> = { security: 270, travelator: 270 };

/** Rotation in degrees of a two cell fixture by its footprint code 1 to 4, see fixtureRot in TerminalGrid. */
export const KIT_ROT: readonly KitTurn[] = [0, 90, 180, 270];

/** Kit asset of a fixture at a level, or undefined when it has no kit sprite. */
export function kitAssetOf(key: FixtureKey, level: number): string | undefined {
  const levels = FIXTURE_LEVEL_ASSET[key];
  if (levels !== undefined) return levels[Math.max(level, 1) - 1];
  return FIXTURE_ASSET[key];
}

/** Cosine and sine of each kit turn, exact, so walk rectangles carry no rounding. */
const KIT_COS_SIN: Record<KitTurn, readonly [number, number]> = { 0: [1, 0], 90: [0, 1], 180: [-1, 0], 270: [0, -1] };

/**
 * Walk rectangles of the fixture whose anchor array cell is anchor, in grid meters on the logical frame, or [] when its
 * kit asset has no walk. The kit art is centred on the footprint bounding box and turned clockwise by the fixture
 * rotation plus its flow turn, the same placement the renderer draws (fixtureBody and drawFixture in the render code).
 */
export function fixtureWalkRects(g: TerminalGrid, anchor: number): MeterRect[] {
  const f = g.fixture[anchor];
  const code = g.fixtureRot[anchor];
  if (f === 0 || code >= 5) return [];
  const key = fixtureKey(f);
  const level = g.fixtureLevel[anchor];
  const asset = kitAssetOf(key, level);
  const entry = asset === undefined ? undefined : FIXTURE_CATALOG.assets.find((a) => a.id === asset);
  if (entry === undefined || entry.walk === undefined) return [];

  const C = TERMINAL_CELL_M;
  const rot = code === 0 ? 0 : code - 1;
  const [along, across] = footprintOf(key, level);
  const [ax, ay] = ROT_STEP[rot];
  const [bx, by] = ACROSS(rot);
  const cell = cellOf(g, anchor);
  const left = (cell.x + Math.min(0, (along - 1) * ax) + Math.min(0, (across - 1) * bx)) * C;
  const top = (cell.y + Math.min(0, (along - 1) * ay) + Math.min(0, (across - 1) * by)) * C;
  const w = (along * Math.abs(ax) + across * Math.abs(bx)) * C;
  const h = (along * Math.abs(ay) + across * Math.abs(by)) * C;
  const turn = ((KIT_ROT[rot] + (KIT_FLOW_TURN[key] ?? 0)) % 360) as KitTurn;
  const [cos, sin] = KIT_COS_SIN[turn];
  const [artW, artH] = entry.size;
  const centreX = left + w / 2;
  const centreY = top + h / 2;
  const place = (u: number, v: number): [number, number] => {
    const lx = u - artW / 2;
    const ly = v - artH / 2;
    return [centreX + lx * cos - ly * sin, centreY + lx * sin + ly * cos];
  };
  return entry.walk.map(([x0, y0, x1, y1]) => {
    const corners = [place(x0, y0), place(x1, y0), place(x0, y1), place(x1, y1)];
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  });
}
