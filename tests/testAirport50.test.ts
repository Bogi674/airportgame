import { describe, expect, it } from 'vitest';
import { Sim } from '@sim/sim';
import { buildTestAirport, OPTIONS } from './helpers';

/** The longest route the traffic code asks for (MAX_ROUTE in src/sim/ops/traffic.ts), in edges. */
const MAX_ROUTE_EDGES = 40;

function routable(per: number): { toStand: number; fromStand: number } {
  const sim = new Sim('TEST-50', OPTIONS);
  sim.parcelOwner.fill(1);
  sim.cash = 500_000_000;
  buildTestAirport(sim, { standsPerRow: per, standCode: 'C' });
  sim.step();
  const net = sim.traffic.net;
  const edge = new Int32Array(256);
  const dir = new Int8Array(256);
  const entries = Array.from(net.entryNode).filter((n) => n >= 0);
  let toStand = 0;
  let fromStand = 0;
  for (let s = 0; s < sim.airfield.data.stands.length; s++) {
    const node = net.standNode[s];
    if (node < 0) continue;
    if (entries.some((e) => net.route(e, node, 'C', 10, 0xff, edge, dir, MAX_ROUTE_EDGES) >= 0)) toStand++;
    if (net.holds.some((h) => net.route(node, h.node, 'C', 10, 0xff, edge, dir, MAX_ROUTE_EDGES) >= 0)) fromStand++;
  }
  return { toStand, fromStand };
}

describe('test airport with 50 code C stands', () => {
  it('routes every stand from the runway and back to a hold', () => {
    const r = routable(50);
    expect(r).toEqual({ toStand: 50, fromStand: 50 });
  });
});
