import type { Pt } from './geom';
import type { RunwayObstacles } from './obstacles';
import { cosLut, PI, sinLut } from './trig';

export type Surface = 'dirt' | 'gravel' | 'grass' | 'asphalt' | 'concrete';
export const SURFACES: readonly Surface[] = ['dirt', 'gravel', 'grass', 'asphalt', 'concrete'];
export type CodeLetter = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export const CODES: readonly CodeLetter[] = ['A', 'B', 'C', 'D', 'E', 'F'];
export type Approach = 'visual' | 'nonPrecision' | 'precision';
export const APPROACHES: readonly Approach[] = ['visual', 'nonPrecision', 'precision'];
export type TaxiKind = 'taxiway' | 'taxilane' | 'rapidExit';
/** Contact stands sit at a terminal with jet bridges, remote stands do not (docs/DESIGN_REVISION_2.md 3.5). Through stands are remote stands an aircraft leaves forward (T72). */
export type StandType = 'contact' | 'remote' | 'through';
export const STAND_TYPES: readonly StandType[] = ['contact', 'remote', 'through'];
/** The four stand sizes (docs/DESIGN_REVISION_2.md section 3.1). */
export type StandSize = 'small' | 'medium' | 'large' | 'xl';
export const STAND_SIZES_ORDER: readonly StandSize[] = ['small', 'medium', 'large', 'xl'];
/** Push back along the left or right fork arc, or the side away from the departure route. */
export type PushbackDir = 'left' | 'right' | 'auto';

export const codeIndex = (c: CodeLetter): number => CODES.indexOf(c);

export interface Runway {
  id: number;
  /** What it cost to build, used for demolition refunds. */
  cost: number;
  /** Threshold A, then threshold B. */
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Compass heading from threshold A to B in whole degrees, 0 to 359. */
  headingDeg: number;
  lengthM: number;
  widthM: number;
  shoulderM: number;
  code: CodeLetter;
  approach: Approach;
  surface: Surface;
  pcr: number;
  condition: number;
  /** Designators such as 09 and 27, with L or R for parallel runways. */
  nameA: string;
  nameB: string;
  /** Works in progress: the runway is closed until `doneTick`. */
  works?: { doneTick: number };
  /** Turn pads at threshold A and B, on the left or right of the heading from A to B. */
  pads?: { a?: PadSide; b?: PadSide };
}

export type PadSide = 'left' | 'right';

export interface Taxiway {
  id: number;
  /** What it cost to build, used for demolition refunds. */
  cost: number;
  kind: TaxiKind;
  points: Pt[];
  code: CodeLetter;
  widthM: number;
  surface: Surface;
  pcr: number;
  condition: number;
  oneWay: boolean;
  /** Preferred direction along the points: 0 none, 1 forward, -1 reverse. Routing avoids the other way but may use it. */
  preferred?: number;
  closed: boolean;
  /** Player setting. */
  userMaxCode: CodeLetter;
  /** Effective maximum code after separation checks. */
  maxCode: CodeLetter;
  speedKmh: number;
  name: string;
  /** Surface works in progress: the taxiway is closed until `doneTick`, then takes the new surface. */
  works?: Works;
  /** Holding positions the player moved further out than the default, per runway and side. */
  holds?: HoldSetting[];
  /** Id of the taxiway this record is a section of (T71). Sections of one line share its name. Missing means its own id. */
  line?: number;
}

/** A holding position moved out by the player: never closer than the default for the runway. */
export interface HoldSetting {
  runwayId: number;
  /** Side of the runway centerline, see `runwaySide`. */
  side: 1 | -1;
  distM: number;
}

/** Which side of a runway's centerline a point is on: 1 left of the heading from threshold A, -1 right. */
export function runwaySide(r: Pick<Runway, 'x1' | 'y1' | 'x2' | 'y2'>, x: number, y: number): 1 | -1 {
  return (r.x2 - r.x1) * (y - r.y1) - (r.y2 - r.y1) * (x - r.x1) < 0 ? 1 : -1;
}

/** A surface change under construction (docs/DESIGN_REVISION_2.md section 2.5). */
export interface Works {
  surface: Surface;
  pcr: number;
  /** Value of the finished pavement, the new build cost. */
  cost: number;
  doneTick: number;
}

export interface Apron {
  id: number;
  /** What it cost to build, used for demolition refunds. */
  cost: number;
  /** Outer ring. */
  polygon: Pt[];
  /** Pieces cut out of it (docs/DESIGN_REVISION_2.md section 4). */
  holes?: Pt[][];
  /** Shown in the inspector, such as Apron 1. */
  name?: string;
  surface: Surface;
  pcr: number;
  condition: number;
}

export interface Stand {
  id: number;
  /** What it cost to build, used for demolition refunds. */
  cost: number;
  number: string;
  x: number;
  y: number;
  /** Compass heading the aircraft nose points to when parked. */
  headingDeg: number;
  type: StandType;
  size: StandSize;
  /** Largest code of the size, for routing. */
  code: CodeLetter;
  surface: Surface;
  pushback: PushbackDir;
  /** Closed stands take no aircraft. */
  closed?: boolean;
  /** Flight categories the stand takes, as `ACCEPT_*` bits in any mix, never zero (user, 2026-11-17). */
  accepts: number;
  /** Built upgrades as `STAND_UPGRADE` bits; absent means none (T66). */
  upgrades?: number;
  /** Upgrade works under way. The stand takes no aircraft until they finish. */
  upgradeWorks?: { upgrade: StandUpgrade; doneTick: number };
  /** The gate desk that boards the stand, by building id and logical terminal cell; absent means the nearest desk. */
  gate?: { building: number; x: number; y: number };
}

/** Upgrades a stand can be given, as bits of `Stand.upgrades` (T66). Append only, the bits are saved. */
export const STAND_UPGRADE = { busBay: 1, hydrantPit: 2, fixedPower: 4 } as const;
export type StandUpgrade = keyof typeof STAND_UPGRADE;

/** Flight categories a stand can be set to take (user, 2026-11-17). Cargo is stored only until cargo flights exist. */
export type FlightCategory = 'ga' | 'commercial' | 'cargo';
export const FLIGHT_CATEGORIES: readonly FlightCategory[] = ['ga', 'commercial', 'cargo'];
export const ACCEPT_GA = 1;
export const ACCEPT_COMMERCIAL = 2;
export const ACCEPT_CARGO = 4;
/** Every valid accepts value is a non zero subset of these bits. */
export const ACCEPT_ALL = ACCEPT_GA | ACCEPT_COMMERCIAL | ACCEPT_CARGO;

/** The accepts bit of a flight category. */
export function acceptBit(c: FlightCategory): number {
  return c === 'ga' ? ACCEPT_GA : c === 'commercial' ? ACCEPT_COMMERCIAL : ACCEPT_CARGO;
}

/** True when a value is a valid accepts bit set: a whole number with at least one known bit and no other. */
export function validAccepts(v: number): boolean {
  return Number.isInteger(v) && v > 0 && (v & ~ACCEPT_ALL) === 0;
}

export interface HoldingPoint {
  x: number;
  y: number;
  runwayId: number;
  taxiwayId: number;
  /** Distance from the runway centerline. */
  distM: number;
  side: 1 | -1;
  /** The default distance for the runway, the closest the point may be. */
  minM: number;
}

export interface RunwayEntry {
  x: number;
  y: number;
  runwayId: number;
  taxiwayId: number;
  /** Takeoff distance available heading toward threshold B and toward A. */
  todaTowardB: number;
  todaTowardA: number;
}

/** A free standing ATC tower. Its square footprint side comes from `BUSINESS.tower.footprintM`. */
export interface Tower {
  id: number;
  /** What it cost to build and upgrade, used for demolition refunds. */
  cost: number;
  /** Centre of the footprint. */
  x: number;
  y: number;
  /** One to five. */
  level: number;
  /** Compass heading of the footprint's up side, whole degrees in [0, 360). */
  headingDeg: number;
}

/** A service road the player drew: 7 m, two lanes, vehicles keep right (T60, D17). */
export interface ServiceRoad {
  id: number;
  /** What it cost to build, used for demolition refunds. */
  cost: number;
  points: Pt[];
}

/** A ground handling depot (T60, D18). Its exit faces the compass heading, which is any whole degree. */
export interface Depot {
  id: number;
  cost: number;
  /** Centre of the footprint. */
  x: number;
  y: number;
  headingDeg: number;
}

/** Supporting buildings of T65 (docs/DESIGN_REVISION_4.md section 5). */
export type BuildingKind = 'fuelFarm' | 'catering' | 'fire' | 'staff' | 'cleaning' | 'workshop';
export const BUILDING_KINDS: readonly BuildingKind[] = ['fuelFarm', 'catering', 'fire', 'staff', 'cleaning', 'workshop'];

/** A supporting building. Its door side faces the compass heading, any whole degree. */
export interface Building {
  id: number;
  /** What it cost to build, fire vehicles included, used for demolition refunds. */
  cost: number;
  kind: BuildingKind;
  x: number;
  y: number;
  headingDeg: number;
  /** Fire vehicles of a fire station, 0 to the data maximum. */
  fireVehicles?: number;
}

/** The square a tower covers, turned to its heading, as four corners. */
export function towerRect(x: number, y: number, sideM: number, headingDeg = 0): Pt[] {
  const h = sideM / 2;
  // The lookup tables, since the sim checks placements with this footprint (hard rule 2).
  const t = (headingDeg * PI) / 180;
  const a = { x: sinLut(t), y: -cosLut(t) };
  const r = { x: -a.y, y: a.x };
  // At heading 0 the up side is north, so the corners run from the north west one clockwise.
  return [
    { x: x - r.x * h + a.x * h, y: y - r.y * h + a.y * h },
    { x: x + r.x * h + a.x * h, y: y + r.y * h + a.y * h },
    { x: x + r.x * h - a.x * h, y: y + r.y * h - a.y * h },
    { x: x - r.x * h - a.x * h, y: y - r.y * h - a.y * h },
  ];
}

/** Everything the renderer and UI need to know about the airfield. */
/** Where the road reaches a baggage bay: the bay id and the world point beyond its staging lanes (docs/BAGGAGE.md 3.4). */
export interface BayAnchor {
  bay: number;
  x: number;
  y: number;
}

export interface AirfieldPayload {
  version: number;
  runways: Runway[];
  taxiways: Taxiway[];
  aprons: Apron[];
  stands: Stand[];
  holding: HoldingPoint[];
  entries: RunwayEntry[];
  /** ATC towers. Missing means none, so older payload literals stay valid. */
  towers?: Tower[];
  /** Service roads and ground handling depots (T60). Missing means none. */
  roads?: ServiceRoad[];
  depots?: Depot[];
  /** Supporting buildings (T65). Missing means none. */
  buildings?: Building[];
  /** Road connection point of every baggage bay, in bay id order (T78). Derived from the terminals, never saved. Missing means none. */
  bayAnchors?: BayAnchor[];
  /** Obstacle surface results per runway, derived from the terrain, land and buildings. */
  obstacles?: RunwayObstacles[];
  /** Stands whose parked box breaks a taxiway clearance, ascending by id. Derived from the layout, never saved. Missing means none. */
  clearanceBreaches?: number[];
}

export const EMPTY_AIRFIELD: AirfieldPayload = { version: 0, runways: [], taxiways: [], aprons: [], stands: [], holding: [], entries: [] };

/** Compass heading to a unit vector in world space. North is -y. */
export function compassVector(deg: number): Pt {
  const a = (deg * PI) / 180;
  const sx = sinLut(a);
  const cy = -cosLut(a);
  const len = Math.sqrt(sx * sx + cy * cy);
  return { x: sx / len, y: cy / len };
}
