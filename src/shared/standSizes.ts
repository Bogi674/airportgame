import { STAND_SIZES } from '@data/index';
import type { AircraftSpec } from '@data/aircraft';
import { acceptBit, STAND_SIZES_ORDER, type CodeLetter, type Stand, type StandSize } from './airfield';

/**
 * Stand size rules (docs/DESIGN_REVISION_2.md section 3): a type belongs to the smallest size whose
 * span covers it, a stand takes any type up to its size, and the stand surface must be on the type's list.
 */

/** Largest code of a size, used for routing and the lead in. */
export const sizeCode = (size: StandSize): CodeLetter => {
  const codes = STAND_SIZES[size].codes;
  return codes[codes.length - 1];
};

/**
 * Longest type a size takes: its depth less the nose clearance, or the wingtip clearance where it has no nose
 * marking (owner, 2026-12-21: stands are sized by length as well as span).
 */
export function maxLengthM(size: StandSize): number {
  const z = STAND_SIZES[size];
  return z.depthM - (z.noseClearanceM ?? z.wingtipClearanceM);
}

/** The smallest size that covers both the wingspan and the length of a type, or null when even the largest is too small. */
export function sizeForType(a: AircraftSpec): StandSize | null {
  for (const s of STAND_SIZES_ORDER) if (a.dimensions.wingspanM <= STAND_SIZES[s].maxSpanM && a.dimensions.lengthM <= maxLengthM(s)) return s;
  return null;
}

/** Size for an aircraft code letter, for older saves that stored a code. */
export function sizeForCode(code: CodeLetter): StandSize {
  for (const s of STAND_SIZES_ORDER) if (STAND_SIZES[s].codes.includes(code)) return s;
  return 'xl';
}

/** Why a type cannot use a stand, or null when it can. */
export function standRefusal(stand: Pick<Stand, 'size' | 'surface'>, a: AircraftSpec): 'span' | 'length' | 'surface' | null {
  if (a.dimensions.wingspanM > STAND_SIZES[stand.size].maxSpanM) return 'span';
  if (a.dimensions.lengthM > maxLengthM(stand.size)) return 'length';
  if (!a.surfaces.includes(stand.surface)) return 'surface';
  return null;
}

/** The accepts bits a new stand of a size starts with, from `stand_sizes.json`. */
export function defaultAccepts(size: StandSize): number {
  let bits = 0;
  for (const c of STAND_SIZES[size].accepts) bits |= acceptBit(c);
  return bits;
}

/**
 * How many sizes a stand is above the aircraft type's own size, for the automatic stand choice: 0 on
 * its own size, 1 on the next larger (user, 2026-11-17). A type too large for every size counts from the largest.
 */
export function sizeGap(size: StandSize, a: AircraftSpec): number {
  const own = sizeForType(a) ?? STAND_SIZES_ORDER[STAND_SIZES_ORDER.length - 1];
  return STAND_SIZES_ORDER.indexOf(size) - STAND_SIZES_ORDER.indexOf(own);
}
