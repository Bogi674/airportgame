import { useEffect, useRef } from 'preact/hooks';
import { GRID_N, SEASONS, WIND_BINS, type SitePayload } from '@shared/site';
import { buildBase } from './Minimap';
import { t } from './strings';

const SIZE = 400;

/** Reads a theme token, so the drawing follows dark and light themes. */
function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Tints the start parcels and draws their outline in the accent color. */
function drawOwned(ctx: CanvasRenderingContext2D, site: SitePayload): void {
  const owned = new Set<number>(site.startParcels);
  const hex = token('--accent').replace('#', '');
  const rgb = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const img = ctx.getImageData(0, 0, SIZE, SIZE);
  const step = GRID_N / SIZE;
  const isOwned = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < SIZE && y < SIZE && owned.has(site.parcelId[Math.floor(y * step) * GRID_N + Math.floor(x * step)] ?? -1);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (!isOwned(x, y)) continue;
      const edge = !isOwned(x - 2, y) || !isOwned(x + 2, y) || !isOwned(x, y - 2) || !isOwned(x, y + 2);
      const a = edge ? 1 : 0.18;
      const i = (y * SIZE + x) * 4;
      for (let c = 0; c < 3; c++) img.data[i + c] = Math.round(img.data[i + c]! * (1 - a) + rgb[c]! * a);
    }
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Preview of a site for the new career wizard (T35, R6-10): land classes, the owned start land with an accent outline,
 * the wind rose of the whole year in the centre and the ideal runway heading as a line through it. The canvas scales
 * to its frame, see `.wz-preview` in wizard.css.
 */
export function SitePreview({ site }: { site: SitePayload | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    ctx.clearRect(0, 0, SIZE, SIZE);
    if (!site) return;
    ctx.drawImage(buildBase(site), 0, 0, SIZE, SIZE);
    drawOwned(ctx, site);
    const freq = new Float64Array(WIND_BINS);
    let max = 0;
    for (let b = 0; b < WIND_BINS; b++) {
      for (let s = 0; s < SEASONS; s++) freq[b] += site.windFreq[s * WIND_BINS + b] ?? 0;
      max = Math.max(max, freq[b]);
    }
    const cx = SIZE / 2;
    const cy = SIZE / 2;
    const r = SIZE * 0.32;
    ctx.fillStyle = token('--surface');
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = token('--accent');
    const half = Math.PI / WIND_BINS;
    for (let b = 0; b < WIND_BINS; b++) {
      if (max <= 0) break;
      const a = (b * 2 * Math.PI) / WIND_BINS - Math.PI / 2;
      const len = (r * freq[b]) / max;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, len, a - half * 0.8, a + half * 0.8);
      ctx.closePath();
      ctx.fill();
    }
    const h = ((site.idealHeadingDeg - 90) * Math.PI) / 180;
    ctx.strokeStyle = token('--ink');
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(h) * (r + 4), cy - Math.sin(h) * (r + 4));
    ctx.lineTo(cx + Math.cos(h) * (r + 4), cy + Math.sin(h) * (r + 4));
    ctx.stroke();
  }, [site]);
  return <canvas ref={ref} data-testid="site-preview" width={SIZE} height={SIZE} role="img" aria-label={t('menu.windRose')} class="wz-preview" />;
}
