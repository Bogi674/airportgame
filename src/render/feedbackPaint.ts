import type { GhostShape } from '@shared/ghost';
import { centeredBox, chipAbovePoint, chipAboveCursor, clampBox, FEEDBACK, WidthCache, type Box } from './feedback';
import { withAlpha } from './overlayRamp';

/** Theme tokens the map feedback reads, all six digit hex colors. */
export interface FeedbackTheme {
  accent: string;
  bad: string;
  good: string;
  /** Dark surface of the measurement pill. */
  pill: string;
  surface: string;
  ink: string;
  /** Text and glyphs on the accent and on the dark pill. */
  onAccent: string;
}

/** The chip near the cursor or the bulldoze box: a placement fit chip or the bulldoze count and refund. */
export type MapChip =
  | { kind: 'fit'; ok: boolean; text: string; rotate: boolean }
  | { kind: 'area'; items: string; refund: string };

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

/**
 * Screen space part of the map feedback (UI revision 6 section 6): handles, the measurement pill, the rotate handle and
 * the chips. Colors come from the theme tokens. Text widths are measured once per string and every box lives in a
 * reused object, so a frame allocates nothing.
 */
export class FeedbackPainter {
  accent = TRANSPARENT;
  bad = TRANSPARENT;
  halo = TRANSPARENT;
  ghostFill = TRANSPARENT;
  selectFill = TRANSPARENT;
  areaFill = TRANSPARENT;
  areaItemFill = TRANSPARENT;
  badFill = TRANSPARENT;
  /** Dash and gap of the outlines in world units, rewritten per frame from the zoom. */
  readonly dash: number[] = [0, 0];
  private theme: FeedbackTheme | null = null;
  private pillFill = TRANSPARENT;
  private chipLip = TRANSPARENT;
  private chipEdge = TRANSPARENT;
  private chip: MapChip | null = null;
  private readonly box: Box = { x: 0, y: 0, w: 0, h: 0 };
  private readonly widths: WidthCache;
  private font = '';
  private fontK = 0;
  private k = 1;

  constructor(private readonly ctx: CanvasRenderingContext2D) {
    this.widths = new WidthCache((text) => ctx.measureText(text).width / this.k);
  }

  setTheme(theme: FeedbackTheme): void {
    const last = this.theme;
    if (last && last.accent === theme.accent && last.bad === theme.bad && last.good === theme.good && last.pill === theme.pill && last.surface === theme.surface && last.ink === theme.ink && last.onAccent === theme.onAccent) return;
    this.theme = theme;
    this.accent = theme.accent;
    this.bad = theme.bad;
    this.halo = withAlpha(theme.accent, FEEDBACK.haloAlpha);
    this.ghostFill = withAlpha(theme.accent, FEEDBACK.ghostFillAlpha);
    this.selectFill = withAlpha(theme.accent, FEEDBACK.selectFillAlpha);
    this.areaFill = withAlpha(theme.bad, FEEDBACK.areaFillAlpha);
    this.areaItemFill = withAlpha(theme.bad, FEEDBACK.areaItemAlpha);
    this.badFill = withAlpha(theme.bad, 0.3);
    this.pillFill = withAlpha(theme.pill, 0.94);
    this.chipLip = withAlpha(theme.ink, 0.14);
    this.chipEdge = withAlpha(theme.ink, 0.12);
  }

  setChip(chip: MapChip | null): void {
    this.chip = chip;
  }

  /** Dash lengths of one frame, constant in screen pixels. */
  setZoom(zoom: number): void {
    this.dash[0] = FEEDBACK.dashPx / zoom;
    this.dash[1] = FEEDBACK.gapPx / zoom;
  }

  private useFont(k: number): void {
    if (k !== this.fontK) {
      this.fontK = k;
      this.font = `700 ${FEEDBACK.fontPx * k}px system-ui, sans-serif`;
    }
    this.k = k;
    this.ctx.font = this.font;
    this.ctx.textBaseline = 'middle';
    this.ctx.textAlign = 'left';
  }

  private roundBox(box: Box, fill: string): void {
    const ctx = this.ctx;
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.w, box.h, box.h / 2);
    ctx.fill();
  }

  /** Handles and measurement pills of the selection, in device pixels. `zoom` is CSS pixels per meter. */
  drawMarks(shapes: readonly GhostShape[], a: number, b: number, cc: number, d: number, e: number, f: number, zoom: number, k: number, viewW: number, viewH: number): void {
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.setLineDash([]);
    let handles = false;
    for (const sh of shapes) {
      if (sh.k === 'handle') handles = true;
      if (sh.k !== 'pill') continue;
      this.useFont(k);
      const h = FEEDBACK.pillHeightPx * k;
      const w = this.widths.width(sh.text) * k + 2 * FEEDBACK.pillPadPx * k;
      const sx = a * sh.x + cc * sh.y + e;
      const sy = b * sh.x + d * sh.y + f - (sh.r * zoom + FEEDBACK.pillGapPx + FEEDBACK.pillHeightPx / 2) * k;
      clampBox(centeredBox(sx, sy, w, h, this.box), viewW, viewH, FEEDBACK.marginPx * k);
      this.roundBox(this.box, this.pillFill);
      ctx.fillStyle = this.theme?.onAccent ?? TRANSPARENT;
      ctx.fillText(sh.text, this.box.x + FEEDBACK.pillPadPx * k, this.box.y + h / 2 + 0.5 * k);
    }
    if (!handles) return;
    ctx.lineWidth = FEEDBACK.handleRingPx * k;
    ctx.strokeStyle = this.accent;
    ctx.fillStyle = this.theme?.onAccent ?? TRANSPARENT;
    for (const sh of shapes) {
      if (sh.k !== 'handle') continue;
      ctx.beginPath();
      ctx.arc(a * sh.x + cc * sh.y + e, b * sh.x + d * sh.y + f, FEEDBACK.handleRadiusPx * k, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  /** Draws the chip of the current mode for a ghost: the fit chip with its rotate handle, or the bulldoze chip over its box. */
  drawChip(boxPts: readonly { x: number; y: number }[] | null, a: number, b: number, cc: number, d: number, e: number, f: number, pointerX: number, pointerY: number, pointerKnown: boolean, k: number, viewW: number, viewH: number): void {
    const chip = this.chip;
    const theme = this.theme;
    if (!chip || !theme) return;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.setLineDash([]);
    this.useFont(k);
    const h = FEEDBACK.chipHeightPx * k;
    const pad = FEEDBACK.chipPadPx * k;
    const iconW = 14 * k;
    const gap = 6 * k;
    if (chip.kind === 'fit') {
      if (!pointerKnown) return;
      const w = pad + iconW + gap + this.widths.width(chip.text) * k + pad;
      chipAboveCursor(pointerX * k, pointerY * k, w, h, viewW, viewH, FEEDBACK.chipGapPx * k, this.box);
      this.chipFrame(this.box, k);
      const cx = this.box.x + pad + iconW / 2;
      const cy = this.box.y + h / 2;
      ctx.lineWidth = 2 * k;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = chip.ok ? theme.good : theme.bad;
      ctx.beginPath();
      if (chip.ok) {
        ctx.moveTo(cx - 5 * k, cy);
        ctx.lineTo(cx - 1.5 * k, cy + 3.5 * k);
        ctx.lineTo(cx + 5 * k, cy - 4 * k);
      } else {
        ctx.moveTo(cx - 4 * k, cy - 4 * k);
        ctx.lineTo(cx + 4 * k, cy + 4 * k);
        ctx.moveTo(cx + 4 * k, cy - 4 * k);
        ctx.lineTo(cx - 4 * k, cy + 4 * k);
      }
      ctx.stroke();
      ctx.lineCap = 'butt';
      ctx.fillStyle = theme.ink;
      ctx.fillText(chip.text, this.box.x + pad + iconW + gap, cy + 0.5 * k);
      if (chip.rotate) this.rotateHandle(pointerX * k, pointerY * k, k);
      return;
    }
    if (!boxPts || boxPts.length < 3) return;
    let sx = 0;
    let top = Infinity;
    for (const p of boxPts) {
      sx += a * p.x + cc * p.y + e;
      top = Math.min(top, b * p.x + d * p.y + f);
    }
    sx /= boxPts.length;
    const w = pad + this.widths.width(chip.items) * k + gap + this.widths.width(chip.refund) * k + pad;
    chipAbovePoint(sx, top, w, h, viewW, viewH, 8 * k, this.box);
    this.chipFrame(this.box, k);
    const cy = this.box.y + h / 2 + 0.5 * k;
    ctx.fillStyle = theme.bad;
    ctx.fillText(chip.items, this.box.x + pad, cy);
    ctx.fillStyle = theme.good;
    ctx.fillText(chip.refund, this.box.x + pad + this.widths.width(chip.items) * k + gap, cy);
  }

  /** The light pill of a chip with its lip, in the panel style. */
  private chipFrame(box: Box, k: number): void {
    const theme = this.theme;
    if (!theme) return;
    const ctx = this.ctx;
    ctx.fillStyle = this.chipLip;
    ctx.beginPath();
    ctx.roundRect(box.x, box.y + 2 * k, box.w, box.h, box.h / 2);
    ctx.fill();
    this.roundBox(box, theme.surface);
    ctx.strokeStyle = this.chipEdge;
    ctx.lineWidth = k;
    ctx.stroke();
  }

  /** Round accent handle above the cursor for the tools that turn today. Drawing only, it adds no edit. */
  private rotateHandle(x: number, y: number, k: number): void {
    const ctx = this.ctx;
    const cy = y - FEEDBACK.rotateLiftPx * k;
    const r = FEEDBACK.rotateRadiusPx * k;
    ctx.fillStyle = this.accent;
    ctx.beginPath();
    ctx.arc(x, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = this.theme?.onAccent ?? TRANSPARENT;
    ctx.lineWidth = 1.6 * k;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, cy, r * 0.5, -Math.PI * 0.4, Math.PI * 1.3);
    ctx.stroke();
    ctx.lineCap = 'butt';
  }
}
