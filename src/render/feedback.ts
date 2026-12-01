import type { Pt } from '@shared/geom';

/**
 * Helpers of the map feedback (UI revision 6 section 6): selection pills, the fit chip and the bulldoze chip. All
 * pure and allocation free per call, so the renderer can use them every frame.
 */

/** Screen sizes in CSS pixels, the same at every zoom. */
export const FEEDBACK = {
  outlinePx: 3,
  haloPx: 4,
  haloAlpha: 0.25,
  ghostFillAlpha: 0.16,
  selectFillAlpha: 0.1,
  areaFillAlpha: 0.08,
  areaItemAlpha: 0.3,
  dashPx: 6,
  gapPx: 5,
  handleRadiusPx: 6,
  handleRingPx: 3,
  pillHeightPx: 22,
  pillPadPx: 9,
  pillGapPx: 14,
  chipHeightPx: 26,
  chipPadPx: 10,
  chipGapPx: 16,
  fontPx: 12,
  marginPx: 4,
  rotateRadiusPx: 8,
  rotateLiftPx: 34,
  maxCachedTexts: 256,
} as const;

/**
 * Text widths in CSS pixels, measured once per distinct string. The caller sets the canvas font before asking, and the
 * measure function returns the width at that font. Strings of unchanged labels never touch `measureText` again.
 */
export class WidthCache {
  private readonly widths = new Map<string, number>();

  constructor(private readonly measure: (text: string) => number) {}

  width(text: string): number {
    let w = this.widths.get(text);
    if (w === undefined) {
      // Edited lengths make new strings all the time, so the cache stays small by starting over.
      if (this.widths.size >= FEEDBACK.maxCachedTexts) this.widths.clear();
      w = this.measure(text);
      this.widths.set(text, w);
    }
    return w;
  }

  get size(): number {
    return this.widths.size;
  }
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A box of the given size centered on (cx, cy), written into `out`. */
export function centeredBox(cx: number, cy: number, w: number, h: number, out: Box): Box {
  out.x = cx - w / 2;
  out.y = cy - h / 2;
  out.w = w;
  out.h = h;
  return out;
}

/** Moves a box inside the viewport, keeping `margin` from every edge. A box wider than the viewport sticks to the left edge. */
export function clampBox(box: Box, viewportW: number, viewportH: number, margin: number): Box {
  box.x = Math.max(margin, Math.min(box.x, viewportW - margin - box.w));
  box.y = Math.max(margin, Math.min(box.y, viewportH - margin - box.h));
  return box;
}

/**
 * The fit chip: above and right of the cursor, so the build readout below the cursor never meets it. Past the right
 * edge it flips to the left of the cursor. The result stays inside the viewport.
 */
export function chipAboveCursor(cursorX: number, cursorY: number, w: number, h: number, viewportW: number, viewportH: number, gap: number, out: Box): Box {
  out.w = w;
  out.h = h;
  out.x = cursorX + gap + w > viewportW ? cursorX - gap - w : cursorX + gap;
  out.y = cursorY - gap - h;
  return clampBox(out, viewportW, viewportH, FEEDBACK.marginPx);
}

/** The bulldoze chip: centered above a point, kept inside the viewport. */
export function chipAbovePoint(x: number, y: number, w: number, h: number, viewportW: number, viewportH: number, gap: number, out: Box): Box {
  out.w = w;
  out.h = h;
  out.x = x - w / 2;
  out.y = y - gap - h;
  return clampBox(out, viewportW, viewportH, FEEDBACK.marginPx);
}

/** The subset of a canvas path the strip outline needs. */
export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
}

const scratch = { x: 0, y: 0 };

/** Unit direction from pts[i] to pts[j] into (out.x, out.y). Returns false for coincident points. */
function direction(pts: readonly Pt[], i: number, j: number, out: { x: number; y: number }): boolean {
  const dx = pts[j]!.x - pts[i]!.x;
  const dy = pts[j]!.y - pts[i]!.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return false;
  out.x = dx / len;
  out.y = dy / len;
  return true;
}

const dirIn = { x: 0, y: 0 };
const dirOut = { x: 0, y: 0 };

/** The point of pts[i] pushed `dist` to the left of the line, joined with a mitre clamped to twice the distance. */
function offsetPoint(pts: readonly Pt[], i: number, dist: number, out: { x: number; y: number }): void {
  const n = pts.length;
  const hasIn = i > 0 && direction(pts, i - 1, i, dirIn);
  const hasOut = i < n - 1 && direction(pts, i, i + 1, dirOut);
  if (!hasIn && !hasOut) {
    out.x = pts[i]!.x;
    out.y = pts[i]!.y;
    return;
  }
  if (!hasIn) {
    dirIn.x = dirOut.x;
    dirIn.y = dirOut.y;
  } else if (!hasOut) {
    dirOut.x = dirIn.x;
    dirOut.y = dirIn.y;
  }
  // Left normals are (-dy, dx). The mitre is their normalized sum, stretched so both edges keep the distance.
  let mx = -dirIn.y - dirOut.y;
  let my = dirIn.x + dirOut.x;
  const ml = Math.hypot(mx, my);
  if (ml < 1e-9) {
    mx = -dirIn.y;
    my = dirIn.x;
  } else {
    mx /= ml;
    my /= ml;
  }
  const along = mx * -dirIn.y + my * dirIn.x;
  const scale = 1 / Math.max(along, 0.5);
  out.x = pts[i]!.x + mx * dist * scale;
  out.y = pts[i]!.y + my * dist * scale;
}

/**
 * Traces the outline of a pavement strip along a polyline: the left edge forward, the right edge back, closed. Ends are
 * flat. Returns false for fewer than two points. Nothing is allocated.
 */
export function traceStrip(path: PathSink, pts: readonly Pt[], halfWidth: number): boolean {
  const n = pts.length;
  if (n < 2) return false;
  for (let pass = 0; pass < 2; pass++) {
    const dist = pass === 0 ? halfWidth : -halfWidth;
    for (let k = 0; k < n; k++) {
      offsetPoint(pts, pass === 0 ? k : n - 1 - k, dist, scratch);
      if (pass === 0 && k === 0) path.moveTo(scratch.x, scratch.y);
      else path.lineTo(scratch.x, scratch.y);
    }
  }
  path.closePath();
  return true;
}
