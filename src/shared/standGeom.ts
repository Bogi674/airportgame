import { AIRCRAFT, standGeometry, type AircraftSpec } from '@data/aircraft';
import { AIRFIELD, STAND_MARKINGS, STAND_SIZES } from '@data/index';
import type { CodeLetter, Stand, StandSize } from './airfield';
import { sizeForType, standRefusal } from './standSizes';
import { atan2Det, cosLut, PI, sinLut } from './trig';

/**
 * Stand geometry shared by the sim and the painter (docs/DESIGN_REVISION_2.md section 3). The stand
 * slot is the stand boundary in meters along the heading from the stop point: `far` is the nose limit,
 * just ahead of the nose gear, and the slot runs back toward the taxilane by the size's depth.
 */

/**
 * Types drawn on a stand: those whose own size it is, else the largest that fit, one per type code. With more
 * codes than bars the bars spread over the length range, the longest first and the shortest last, so every
 * type has a bar of a type at least as long as itself (T105).
 */
export function standTypes(size: StandSize): AircraftSpec[] {
  const own = AIRCRAFT.filter((a) => sizeForType(a) === size);
  const pool = own.length > 0 ? own : AIRCRAFT.filter((a) => fitsSize(size, a));
  const seen = new Set<string>();
  const all: AircraftSpec[] = [];
  for (const a of pool.slice().sort((p, q) => q.dimensions.lengthM - p.dimensions.lengthM || q.dimensions.wingspanM - p.dimensions.wingspanM)) {
    if (seen.has(a.icaoType)) continue;
    seen.add(a.icaoType);
    all.push(a);
  }
  const m = STAND_MARKINGS.maxStopBars;
  if (all.length <= m) return all;
  const out: AircraftSpec[] = [];
  for (let k = 0; k < m; k++) out.push(all[Math.round((k * (all.length - 1)) / (m - 1))]);
  return out;
}

/** True when a type's span and length are within a size. */
function fitsSize(size: StandSize, a: AircraftSpec): boolean {
  const r = standRefusal({ size, surface: 'concrete' }, a);
  return r !== 'span' && r !== 'length';
}

/** Along the heading from the stand point: the stop bar of the k-th type of a stand, nose gear on it. */
export function stopBarOffset(size: StandSize, k: number): number {
  return -k * STAND_SIZES[size].stopBarGapM;
}

/**
 * Index of the stop bar a type stops on: its own bar, else the last bar of a type at least as long, so its tail stays
 * inside that type's, else the first bar (T105).
 */
export function stopBarIndex(size: StandSize, type: AircraftSpec): number {
  const types = standTypes(size);
  const own = types.findIndex((a) => a.icaoType === type.icaoType);
  if (own >= 0) return own;
  let k = 0;
  for (let i = 0; i < types.length; i++) if (types[i].dimensions.lengthM >= type.dimensions.lengthM) k = i;
  return k;
}

/** Signed meters along the stand heading from the stand point to the centre of the type parked with its nose gear on its stop bar. */
function parkedAlongM(size: StandSize, type: AircraftSpec): number {
  return stopBarOffset(size, stopBarIndex(size, type)) + standGeometry(type).noseGearM - type.dimensions.lengthM / 2;
}

/** The same offset read back from `parkedCentre` of a stand at the origin facing heading 0 (toward -y), so the pose has one definition. */
export function parkedOffsetM(size: StandSize, type: AircraftSpec): number {
  return -parkedCentre({ x: 0, y: 0, headingDeg: 0, size }, type).y;
}

export interface ParkedPose {
  x: number;
  y: number;
  /** Radians, nose along the stand heading. */
  heading: number;
}

/** World centre and heading of a type parked on a stand with its nose gear exactly on the stop bar the painter draws. */
export function parkedCentre(stand: Pick<Stand, 'x' | 'y' | 'headingDeg' | 'size'>, type: AircraftSpec): ParkedPose {
  const a = (stand.headingDeg * PI) / 180;
  const dx = sinLut(a);
  const dy = -cosLut(a);
  const along = parkedAlongM(stand.size, type);
  return { x: stand.x + dx * along, y: stand.y + dy * along, heading: atan2Det(dy, dx) };
}

export interface StandSlot {
  /** Along the heading from the stop point, toward the taxilane when negative. */
  near: number;
  /** Along the heading from the stop point: the nose limit. */
  far: number;
  widthM: number;
}

/** The stand slot of a size, or null when no aircraft type is rated for it. */
export function standSlot(size: StandSize): StandSlot | null {
  const types = standTypes(size);
  if (types.length === 0) return null;
  const spec = STAND_SIZES[size];
  const far = (spec.noseClearanceM ?? spec.wingtipClearanceM) + standGeometry(types[0]).noseGearM;
  return { near: far - spec.depthM, far, widthM: spec.widthM };
}

/**
 * Meters from the tail edge of the stand slot back to where the stand axis meets the lead in
 * centerline (D3 measures the snap reach this way). Negative when the centerline runs inside the slot.
 */
export function leadInGapM(stand: Pick<Stand, 'x' | 'y' | 'size'>, hit: { x: number; y: number }, slot: StandSlot): number {
  return Math.hypot(hit.x - stand.x, hit.y - stand.y) + slot.near;
}

/** Spare meters the snapped stand keeps beyond the lead in clearance, so rounding never turns it red. */
const SNAP_SPARE_M = 1;

/**
 * The tail gap a snapped stand takes from its lead in centerline: the fork radius, or more when the
 * lead in taxiway's half span plus the size's wingtip clearance needs more room (the T57 rule).
 */
export function leadInTargetGapM(size: StandSize, taxiCode: CodeLetter): number {
  const spec = STAND_SIZES[size];
  return Math.max(spec.forkRadiusM, AIRFIELD.codes[taxiCode].spanM / 2 + spec.wingtipClearanceM) + SNAP_SPARE_M;
}
