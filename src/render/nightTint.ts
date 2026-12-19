import { PAINT } from '@data/index';

const DAY_MINUTES = 24 * 60;

/**
 * Strength of the night tint, 0 by day and 1 in full night, at `minute` minutes after midnight (R6-13).
 * It rises over the fade after dusk and falls over the fade before dawn, so it never shows while the top
 * bar still shows the sun.
 */
export function nightStrength(minute: number, night = PAINT.night): number {
  const sinceDusk = (((minute - night.duskMinute) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  const length = (((night.dawnMinute - night.duskMinute) % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  if (sinceDusk >= length) return 0;
  return Math.min(1, sinceDusk / night.fadeMinutes, (length - sinceDusk) / night.fadeMinutes);
}

/** Multiplies everything drawn so far on the canvas by the night color at the given strength. */
export function paintNightTint(ctx: CanvasRenderingContext2D, strength: number, width: number, height: number): void {
  if (strength <= 0) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = strength;
  ctx.fillStyle = PAINT.night.color;
  ctx.fillRect(0, 0, width, height);
  ctx.restore();
}
