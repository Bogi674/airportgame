import { describe, expect, it } from 'vitest';
import type { AirfieldPayload } from '@shared/airfield';
import { paintStands } from '@render/markings/standPaint';
import { ownedSim, run } from './helpers';

/** Every stand box shows its number, unpaved stands included (R6-12). */

type Command = Parameters<typeof run>[1];

function scene(): AirfieldPayload {
  const sim = ownedSim();
  const errors: string[] = [];
  const go = (c: Command): void => {
    errors.push(...run(sim, c));
  };
  go({ type: 'buildRunway', x: 3000, y: 5000, headingDeg: 90, lengthM: 2600, code: 'C', approach: 'precision', surface: 'asphalt', tier: 2 });
  go({ type: 'buildTaxiway', points: [{ x: 3000, y: 5190 }, { x: 5000, y: 5190 }], code: 'C', kind: 'taxiway', surface: 'grass', tier: 2 });
  go({ type: 'buildApron', polygon: [{ x: 3400, y: 5196 }, { x: 4200, y: 5196 }, { x: 4200, y: 5320 }, { x: 3400, y: 5320 }], surface: 'grass', tier: 2 });
  go({ type: 'buildStands', x: 3600, y: 5290, headingDeg: 180, count: 1, spacingM: 60, standType: 'remote', size: 'medium', surface: 'grass' });
  if (errors.length > 0) throw new Error(`scene failed: ${errors.join(', ')}`);
  return sim.airfield.data;
}

/** Records the text of every fillText call the stand painter makes. */
function texts(af: AirfieldPayload): string[] {
  const found: string[] = [];
  const state: Record<string, unknown> = { fillStyle: '#000', strokeStyle: '#000' };
  const ctx = new Proxy(state, {
    get(target, prop) {
      if (typeof prop === 'symbol') return undefined;
      if (prop in target) return target[prop];
      if (prop === 'measureText') return (): { width: number } => ({ width: 1 });
      if (prop === 'fillText') return (text: string): void => {
        found.push(text);
      };
      return (): void => undefined;
    },
    set(target, prop, value: unknown) {
      if (typeof prop === 'string') target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  paintStands(ctx, af, af.stands, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6, scale: 4 });
  return found;
}

describe('stand number labels', () => {
  it('draw the number of an unpaved stand with a lead in', () => {
    const af = scene();
    const stand = af.stands[0];
    expect(stand).toBeDefined();
    expect(stand.surface).toBe('grass');
    expect(texts(af)).toContain(stand.number);
  });
});
