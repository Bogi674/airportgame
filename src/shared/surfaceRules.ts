import { AIRCRAFT } from '@data/aircraft';
import { AIRFIELD, SURFACE_DATA, SURFACE_SPEC } from '@data/index';
import { APPROACHES, codeIndex, type Approach, type CodeLetter, type Runway, type Surface, type Taxiway } from './airfield';
import { TICKS_PER_DAY } from './business';

/**
 * Surface rules shared by the sim and the UI previews (docs/DESIGN_REVISION_2.md section 2.5):
 * which codes a surface allows, what a change costs and how long the works take.
 */

export const SURFACE_ORDER: readonly Surface[] = ['grass', 'dirt', 'gravel', 'asphalt', 'concrete'];
export const surfaceRank = (s: Surface): number => SURFACE_ORDER.indexOf(s);
export const isPaved = (s: Surface): boolean => SURFACE_SPEC[s].paint === 'full';

export function surfaceAllowsCode(surface: Surface, code: CodeLetter): boolean {
  return SURFACE_SPEC[surface].allowedCodes.includes(code);
}

/** Strength tier and cost factor of a surface. */
export function tierOf(surface: Surface, tier: number): { pcr: number; factor: number; tier: number } {
  const tiers = SURFACE_SPEC[surface].pcrTiers;
  const i = Math.max(0, Math.min(tiers.length - 1, Math.floor(tier)));
  return { pcr: tiers[i], factor: SURFACE_DATA.tierCostFactor[i] ?? 1, tier: i };
}

/** Cost per square meter of a surface at a strength tier. */
export const unitCost = (surface: Surface, tier: number): number => SURFACE_SPEC[surface].costPerM2 * tierOf(surface, tier).factor;

/** Cost per square meter of a runway at its current strength tier, from its stored PCR value. */
export function runwayUnitCost(r: Pick<Runway, 'surface' | 'pcr'>): number {
  return SURFACE_SPEC[r.surface].costPerM2 * tierOf(r.surface, Math.max(0, SURFACE_SPEC[r.surface].pcrTiers.indexOf(r.pcr))).factor;
}

export function polylineLength(points: readonly { x: number; y: number }[]): number {
  let l = 0;
  for (let i = 1; i < points.length; i++) l += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return l;
}

/** Pavement area of a taxiway with its paved shoulders, in square meters. */
export function taxiwayArea(t: Pick<Taxiway, 'points' | 'widthM' | 'code'>, surface: Surface): number {
  const shoulder = isPaved(surface) ? AIRFIELD.codes[t.code].taxiwayShoulderM : 0;
  return polylineLength(t.points) * (t.widthM + 2 * shoulder);
}

/** Whole game days the works on `areaM2` of a surface take. */
export function worksDays(surface: Surface, areaM2: number): number {
  return Math.max(SURFACE_DATA.minWorksDays, Math.ceil((SURFACE_SPEC[surface].worksDaysPerKm2 * areaM2) / 1e6));
}

export const worksTicks = (days: number): number => days * TICKS_PER_DAY;

/** Share of a removed apron piece, or demolished object, that is paid back. */
export const REFUND_SHARE = 0.25;

/** Price of an approach type, paid when a runway moves up to it and refunded when it moves down. */
export const APPROACH_FEE: Record<Approach, number> = { visual: 0, nonPrecision: 250_000, precision: 1_200_000 };

/** Net cash of a runway class and approach change, positive when it pays and negative when it refunds. */
export function runwayReclassNet(r: Pick<Runway, 'surface' | 'pcr' | 'widthM' | 'shoulderM' | 'lengthM' | 'approach'>, code: CodeLetter, approach: Approach): number {
  const row = AIRFIELD.codes[code];
  const newFull = row.runwayWidthM + 2 * (isPaved(r.surface) ? row.runwayShoulderM : 0);
  const oldFull = r.widthM + 2 * r.shoulderM;
  const areaCost = (newFull - oldFull) * r.lengthM * runwayUnitCost(r);
  const fee = APPROACH_FEE[approach] - APPROACH_FEE[r.approach];
  return Math.round((areaCost > 0 ? areaCost : areaCost * REFUND_SHARE) + (fee > 0 ? fee : fee * REFUND_SHARE));
}

/** Price of resurfacing `area` square meters to a surface at a strength tier. */
export function resurfaceCost(area: number, surface: Surface, tier: number): number {
  return Math.round(area * SURFACE_SPEC[surface].costPerM2 * tierOf(surface, tier).factor * 0.6);
}

/**
 * Cash of a whole runway edit as ObjectPanel applies it: the class and approach change first, then
 * the resurfacing on the new class widths. Positive pays, negative refunds.
 */
export function runwayEditCost(r: Pick<Runway, 'surface' | 'pcr' | 'widthM' | 'shoulderM' | 'lengthM' | 'approach' | 'code'>, code: CodeLetter, approach: Approach, surface: Surface, tier: number): number {
  const reclass = code !== r.code || approach !== r.approach ? runwayReclassNet(r, code, approach) : 0;
  if (surface === r.surface && tierOf(surface, tier).pcr === r.pcr) return reclass;
  const row = AIRFIELD.codes[code];
  const width = row.runwayWidthM + 2 * (isPaved(r.surface) ? row.runwayShoulderM : 0);
  return reclass + resurfaceCost(width * r.lengthM, surface, tier);
}

/** A runway edit, as the inspector and the runway tool describe it. */
export interface RunwayEdit {
  lengthDeltaM?: number;
  code?: CodeLetter;
  approach?: Approach;
  /** Resurfacing, to this surface (the same surface for a strength change). */
  surface?: Surface;
  /** New pavement added beside the runway, such as a turn pad. */
  areaM2?: number;
}

/** Days a runway closes for an edit: the pavement that changes, plus fitting out a new approach type. 0 for no change. */
export function runwayWorksDays(r: Pick<Runway, 'lengthM' | 'widthM' | 'shoulderM' | 'surface' | 'approach' | 'code'>, e: RunwayEdit): number {
  const W = AIRFIELD.runwayWorks;
  const full = r.widthM + 2 * r.shoulderM;
  let area = 0;
  let surface = r.surface;
  if (e.lengthDeltaM) area += Math.abs(e.lengthDeltaM) * full;
  if (e.code && e.code !== r.code) {
    const row = AIRFIELD.codes[e.code];
    area += Math.abs(row.runwayWidthM + 2 * (isPaved(r.surface) ? row.runwayShoulderM : 0) - full) * r.lengthM;
  }
  if (e.surface) {
    surface = e.surface;
    area += r.lengthM * full;
  }
  if (e.areaM2) area += e.areaM2;
  let days = area > 0 ? Math.max(SURFACE_DATA.minWorksDays, Math.ceil((SURFACE_SPEC[surface].worksDaysPerKm2 * area * W.areaFactor) / 1e6)) : 0;
  if (e.approach && e.approach !== r.approach) {
    days += APPROACHES.indexOf(e.approach) > APPROACHES.indexOf(r.approach) ? W.approachDays[e.approach] : SURFACE_DATA.minWorksDays;
  }
  return days;
}

export interface SurfaceChange {
  /** Cash change: negative for spending, positive for a downgrade refund. */
  cashDelta: number;
  days: number;
  upgrade: boolean;
}

/**
 * Price and duration of changing a taxiway's surface or strength. An upgrade pays for the new
 * pavement; a downgrade refunds a share of the old value and pays for the new surface.
 */
export function surfaceChange(t: Pick<Taxiway, 'points' | 'widthM' | 'code' | 'surface' | 'pcr'>, surface: Surface, tier: number): SurfaceChange {
  const oldTier = Math.max(0, SURFACE_SPEC[t.surface].pcrTiers.indexOf(t.pcr));
  const oldUnit = unitCost(t.surface, oldTier);
  const newUnit = unitCost(surface, tier);
  const area = taxiwayArea(t, surface);
  const upgrade = surfaceRank(surface) > surfaceRank(t.surface) || (surface === t.surface && newUnit >= oldUnit);
  const cashDelta = upgrade
    ? -Math.round(area * newUnit)
    : Math.round(taxiwayArea(t, t.surface) * oldUnit * SURFACE_SPEC[t.surface].refundShare - area * newUnit);
  return { cashDelta, days: worksDays(surface, area), upgrade };
}

/**
 * The first assigned aircraft type that could use a taxiway of this code but not this surface,
 * or null when every assigned type accepts it.
 */
export function excludedType(code: CodeLetter, surface: Surface, assignedTypes: readonly number[]): string | null {
  for (const i of [...new Set(assignedTypes)].sort((a, b) => a - b)) {
    const a = AIRCRAFT[i];
    if (!a || codeIndex(a.derivedForReading.code) > codeIndex(code)) continue;
    if (!a.surfaces.includes(surface)) return a.name;
  }
  return null;
}
