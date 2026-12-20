import { useEffect, useState } from 'preact/hooks';
import catalog from '../../data/fixtures/catalog.json';
import { ensurePacks, KIT_CATEGORIES } from '../../render/sprites/fixtureKit';
import { bakeFixture, type FixtureSprite } from '../../render/sprites/fixtureSprite';

/** Pixels per meter of the kit sheet. Large enough to read the detail, small enough to fit 152 cells. */
const SHEET_PPM = 30;

interface CatalogAsset {
  id: string;
  name: string;
  category: string;
}

interface CatalogCategory {
  id: string;
  name: string;
}

interface BakedCell {
  id: string;
  sprite: FixtureSprite | null;
}

interface BakedSection {
  id: string;
  name: string;
  cells: BakedCell[];
}

const CATEGORIES = catalog.categories as CatalogCategory[];
const ASSETS = catalog.assets as CatalogAsset[];

/** Copies a baked sprite onto the cell canvas, which is sized to the sprite by the caller. */
function paintSprite(sprite: FixtureSprite) {
  return (el: HTMLCanvasElement | null) => {
    el?.getContext('2d')?.drawImage(sprite.canvas, 0, 0);
  };
}

/**
 * Developer only page opened with `?fixtures` (BUG2, T73). It bakes every asset of the terminal kit catalog with the
 * game's sprite baker, so a missing pack or a broken op shows at once. Never linked from the game.
 */
export function FixturesPage() {
  const [sections, setSections] = useState<BakedSection[] | null>(null);

  useEffect(() => {
    let alive = true;
    void ensurePacks(KIT_CATEGORIES).then(() => {
      if (!alive) return;
      setSections(
        CATEGORIES.map((cat) => ({
          id: cat.id,
          name: cat.name,
          cells: ASSETS.filter((a) => a.category === cat.id).map((a) => ({
            id: a.id,
            sprite: bakeFixture(a.id, 3, 0, SHEET_PPM, null),
          })),
        })),
      );
    });
    return () => {
      alive = false;
    };
  }, []);

  const baked = sections?.reduce((n, s) => n + s.cells.filter((c) => c.sprite !== null).length, 0) ?? 0;

  return (
    <div
      data-testid="fixtures"
      data-ready={sections === null ? undefined : '1'}
      data-baked={sections === null ? undefined : String(baked)}
      data-total={sections === null ? undefined : String(ASSETS.length)}
      style="position:fixed;inset:0;overflow:auto;box-sizing:border-box;padding:24px;background:var(--surface);color:var(--ink)"
    >
      {sections?.map((section) => (
        <section key={section.id} style="margin-bottom:24px">
          <h2 style="font:600 16px system-ui,sans-serif;margin:0 0 12px">{section.name}</h2>
          <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-end">
            {section.cells.map((cell) => (
              <div
                key={cell.id}
                data-missing={cell.sprite === null ? '1' : undefined}
                style="display:flex;flex-direction:column;align-items:flex-start;gap:4px"
              >
                {cell.sprite !== null && (
                  <canvas
                    width={cell.sprite.canvas.width}
                    height={cell.sprite.canvas.height}
                    ref={paintSprite(cell.sprite)}
                  />
                )}
                <span style="font:11px system-ui,sans-serif;color:var(--ink-2)">{cell.id}</span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
