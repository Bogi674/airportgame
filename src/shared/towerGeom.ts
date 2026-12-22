import { apronContains, overlaps } from './apronGeom';
import { standBox } from './clearance';
import { bounds, distToSegment, pointInPolygon, type Pt } from './geom';
import { standSlot } from './standGeom';
import type { AirfieldPayload, Stand } from './airfield';

/**
 * Where a free standing tower may stand (task T40 R2). The footprint is a
 * square of `tower.footprintM` in metres and it must stay clear of every paved surface and of
 * every stand, because an aircraft taxis or parks there.
 */

/** Spacing of the points that test the footprint, in metres. */
const SAMPLE_M = 1;

/** Parked boxes of every stand whose size has a defined stand slot. */
function standBoxes(stands: readonly Stand[]): Pt[][] {
  const out: Pt[][] = [];
  for (const s of stands) {
    const slot = standSlot(s.size);
    if (slot) out.push(standBox(s, slot));
  }
  return out;
}

/** True when a point lies on a runway, a taxiway, an apron or a stand. */
function onPavement(af: AirfieldPayload, boxes: readonly (readonly Pt[])[], x: number, y: number): boolean {
  for (const a of af.aprons) if (apronContains(a, x, y)) return true;
  for (const r of af.runways) if (distToSegment(x, y, r.x1, r.y1, r.x2, r.y2) < r.widthM / 2 + r.shoulderM) return true;
  for (const t of af.taxiways) {
    for (let i = 1; i < t.points.length; i++) {
      if (distToSegment(x, y, t.points[i - 1].x, t.points[i - 1].y, t.points[i].x, t.points[i].y) < t.widthM / 2) return true;
    }
  }
  for (const box of boxes) if (pointInPolygon(x, y, box)) return true;
  return false;
}

/** True when the square footprint touches pavement or a stand. The sim refuses the build on true. */
export function towerBlocked(af: AirfieldPayload, rect: readonly Pt[]): boolean {
  const b = bounds(rect);
  const boxes = standBoxes(af.stands);
  for (let y = b.minY; y <= b.maxY; y += SAMPLE_M) {
    for (let x = b.minX; x <= b.maxX; x += SAMPLE_M) {
      if (pointInPolygon(x, y, rect) && onPavement(af, boxes, x, y)) return true;
    }
  }
  // The edges themselves are part of the footprint even when the grid step misses them.
  for (let i = 0; i < rect.length; i++) {
    const p = rect[i];
    if (onPavement(af, boxes, p.x, p.y)) return true;
  }
  return false;
}

/** True when two footprints share any area. Exact for any heading. */
export function towersOverlap(a: readonly Pt[], b: readonly Pt[]): boolean {
  return overlaps(a, b);
}
