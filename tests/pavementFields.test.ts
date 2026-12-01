import { describe, expect, it } from 'vitest';
import { buildPavement } from '@shared/pavement/pavement';
import { taxiGraph } from '@shared/pavement/fromAirfield';
import { ownedSim, run } from './helpers';

/** The painted pavement fields must not change when the edge light lines are added (R6-12). */

function scene() {
  const sim = ownedSim();
  const errors: string[] = [];
  const go = (...c: Parameters<typeof run>[1][]): void => {
    errors.push(...run(sim, ...c));
  };
  go({ type: 'buildRunway', x: 3000, y: 5000, headingDeg: 90, lengthM: 2600, code: 'C', approach: 'precision', surface: 'asphalt', tier: 2 });
  for (let k = 0; k < 4; k++) {
    const y = 5190 + k * 60;
    const points = [{ x: 3000, y }, { x: 4000, y }, { x: 4300, y: y + 40 }, { x: 5600, y: y + 40 }, { x: 6000, y: y + 120 }];
    go({ type: 'buildTaxiway', points, code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
  }
  if (errors.length > 0) throw new Error(`scene failed: ${errors.join(', ')}`);
  return sim.airfield.data;
}

/** 32 bit FNV-1a over the text, so a stored checksum pins the geometry without a huge literal. */
function fnv(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

describe('pavement fields', () => {
  it('keep the painted geometry for one airfield', () => {
    const pave = buildPavement(taxiGraph(scene().taxiways).graph);
    const { fills, shoulders, edgeLines, centerlines, stripes, markers, joints, signs } = pave;
    const text = JSON.stringify({ fills, shoulders, edgeLines, centerlines, stripes, markers, joints, signs });
    expect({ length: text.length, hash: fnv(text) }).toEqual({ length: 38832, hash: 2960384365 });
  });
});
