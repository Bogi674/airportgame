import { useEffect, useRef } from 'preact/hooks';
import { FIXTURE_CATALOG } from '@data/index';
import { ensurePacks, type KitCategory } from '../render/sprites/fixtureKit';
import { bakeFixture } from '../render/sprites/fixtureSprite';

/** Card thumbnail size in CSS pixels, the 96 by 60 frame of the other build menu thumbnails. */
const CARD_W = 96;
const CARD_H = 60;
/** Free border around the sprite in CSS pixels. */
const INSET = 4;
const BG = '#d3dadd';

/** The kit sprite of a prop or fixture asset at full detail, fitted into the card thumbnail without changing its proportions. */
export function PropThumb({ asset, w = CARD_W, h = CARD_H }: { asset: string; w?: number; h?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const spec = FIXTURE_CATALOG.assets.find((a) => a.id === asset);
    const canvas = ref.current;
    if (!spec || !canvas) return;
    let live = true;
    void ensurePacks([spec.category as KitCategory]).then(() => {
      if (!live) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // Pixels per meter that fit the sprite with its shadow pad into the frame. The sprite keeps its true proportions.
      const [specW, specD] = spec.size;
      const ppm = Math.min((w - 2 * INSET) / (specW + 1.4), (h - 2 * INSET) / (specD + 1.4)) * dpr;
      const sprite = bakeFixture(asset, 3, 0, Math.round(ppm * 100) / 100, null);
      if (!sprite) return;
      const sw = sprite.canvas.width;
      const sh = sprite.canvas.height;
      ctx.drawImage(sprite.canvas, (canvas.width - sw) / 2, (canvas.height - sh) / 2);
    });
    return () => {
      live = false;
    };
  }, [asset, w, h]);
  return <canvas ref={ref} style={`width:${w}px;height:${h}px;max-width:100%;display:block`} aria-hidden="true" />;
}
