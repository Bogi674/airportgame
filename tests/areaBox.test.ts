import { describe, expect, it } from 'vitest';
import { EMPTY_AIRFIELD, type Stand } from '@shared/airfield';
import { areaObjects, boxPolygon } from '../src/ui/tools/demolishPlans';

const stand = (id: number, x: number, y: number): Stand => ({ id, x, y, headingDeg: 0 }) as Stand;

describe('area bulldoze box', () => {
  it('heading 0 gives the axis aligned corners in the old order', () => {
    const poly = boxPolygon({ x0: 100, y0: 50, x1: 20, y1: 80 });
    expect(poly).toEqual([
      { x: 20, y: 50 },
      { x: 100, y: 50 },
      { x: 100, y: 80 },
      { x: 20, y: 80 },
    ]);
  });

  it('a turned box takes the stands of its own row and leaves out the ones only the axis box holds', () => {
    // Heading 30: the box runs 100 m along the row direction and 100 m up the box, so its release corner is turned.
    const r = { x: 0.8660254037844387, y: 0.5 };
    const a = { x: 0.5, y: -0.8660254037844387 };
    const release = { x: 100 * r.x + 100 * a.x, y: 100 * r.y + 100 * a.y };
    const box = { x0: 0, y0: 0, x1: release.x, y1: release.y, headingDeg: 30 };
    const af = {
      ...EMPTY_AIRFIELD,
      stands: [
        stand(1, 10 * r.x + 50 * a.x, 10 * r.y + 50 * a.y),
        stand(2, 40 * r.x + 50 * a.x, 40 * r.y + 50 * a.y),
        // Inside the axis box with the same corners, but past the turned box's far side.
        stand(3, 120, -5),
      ],
    };
    const turned = areaObjects(af, box).map((o) => o.id);
    expect(turned).toEqual([1, 2]);
    const axis = areaObjects(af, { x0: 0, y0: 0, x1: release.x, y1: release.y }).map((o) => o.id);
    expect(axis).toContain(3);
  });
});
