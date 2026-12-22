import { describe, expect, it } from 'vitest';
import { acr, AIRCRAFT } from '@data/aircraft';
import { codeIndex } from '@shared/airfield';
import { surfaceIndex, TaxiNetwork } from '@sim/airfield/network';
import { AcState } from '@sim/ops/traffic';
import { buildTestAirport, ownedSim, run } from './helpers';

interface TrafficInternals {
  allocAircraft(): number;
  extendBehind(i: number): boolean;
  detectDeadlocks(): void;
  planDeparture(i: number): void;
  net: TaxiNetwork;
  deadlockUntil: Int32Array;
  tick: number;
}

describe('AUD-02 slice 4: holds, ACR rigid/flex, short connector braking, extendBehind, detectDeadlocks', () => {
  it('records HoldInfo for both sides of a crossing taxiway with distinct edges and side-matched holdDist', () => {
    const sim = ownedSim();
    run(sim, { type: 'buildRunway', x: 3000, y: 5000, headingDeg: 90, lengthM: 2200, code: 'C', approach: 'precision', surface: 'asphalt', tier: 2 });
    run(sim, { type: 'buildTaxiway', points: [{ x: 4000, y: 4700 }, { x: 4000, y: 5300 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });

    const af = sim.airfield.data;
    expect(af.entries).toHaveLength(1);
    const en = af.entries[0];
    const hs = af.holding.filter((h) => h.runwayId === en.runwayId && h.taxiwayId === en.taxiwayId);
    expect(hs).toHaveLength(2);

    // Move one side further out so the two sides have distinct hold distances.
    const moved = hs[0];
    expect(run(sim, { type: 'moveHolding', runwayId: en.runwayId, taxiwayId: en.taxiwayId, side: moved.side, distM: moved.minM + 50 })).toEqual([]);

    const net = TaxiNetwork.build(sim.airfield.data, 1);
    const entryHolds = net.holds.filter((h) => h.entryIdx === 0);
    expect(entryHolds).toHaveLength(2);
    expect(entryHolds[0].edge).not.toBe(entryHolds[1].edge);

    const updatedHs = sim.airfield.data.holding.filter((h) => h.runwayId === en.runwayId && h.taxiwayId === en.taxiwayId);
    for (const hi of entryHolds) {
      const other = net.edgeFrom[hi.edge] === hi.node ? net.edgeTo[hi.edge] : net.edgeFrom[hi.edge];
      const vx = net.nodeX[other] - en.x;
      const vy = net.nodeY[other] - en.y;
      const expected = updatedHs.find((h) => (h.x - en.x) * vx + (h.y - en.y) * vy > 0);
      expect(expected).toBeDefined();
      expect(hi.holdDist).toBeCloseTo(Math.hypot(expected!.x - en.x, expected!.y - en.y), 5);
    }
  });

  it('routes with ACR_FLEX on asphalt and rejects concrete when PCR*1.1 sits between flex and rigid ACR', () => {
    const sim = ownedSim();
    buildTestAirport(sim);

    const typeIdx = AIRCRAFT.findIndex((a) => a.derivedForReading.code === 'C' && a.surfaces.includes('asphalt') && a.surfaces.includes('concrete'));
    expect(typeIdx).toBeGreaterThanOrEqual(0);
    const spec = AIRCRAFT[typeIdx];
    const flex = acr(spec, 'asphalt');
    const rigid = acr(spec, 'concrete');
    expect(rigid).toBeGreaterThan(flex);

    // Choose PCR so flex <= PCR * 1.1 < rigid.
    const midPcr = flex * 0.95;
    expect(midPcr * 1.1).toBeGreaterThanOrEqual(flex);
    expect(midPcr * 1.1).toBeLessThan(rigid);

    const net = TaxiNetwork.build(sim.airfield.data, 1);
    const outE = new Int32Array(64);
    const outD = new Int8Array(64);
    const standNode = net.standNode[0];
    const entryNode = net.entryNode[0];

    // Put a taxiway edge along the route into the midPcr regime as asphalt, then concrete.
    const baseLen = net.route(standNode, entryNode, spec.derivedForReading.code, flex, 0b11111, outE, outD, 64, rigid);
    expect(baseLen).toBeGreaterThan(0);
    const testEdge = outE[Math.floor(baseLen / 2)];
    net.edgePcr[testEdge] = midPcr;

    net.edgeSurface[testEdge] = surfaceIndex('asphalt');
    const asphaltLen = net.route(standNode, entryNode, spec.derivedForReading.code, flex, 0b11111, outE, outD, 64, rigid);
    expect(asphaltLen).toBeGreaterThan(0);

    // Make all edges of the parallel taxiway/connectors concrete with midPcr so no concrete-only bypass exists.
    for (let e = 0; e < net.edgeCount; e++) {
      net.edgePcr[e] = midPcr;
      net.edgeSurface[e] = surfaceIndex('concrete');
    }
    expect(net.route(standNode, entryNode, spec.derivedForReading.code, flex, 0b11111, outE, outD, 64, rigid)).toBe(-1);

    // Verify Traffic.planDeparture passes both ACR_FLEX and ACR_RIGID to net.route.
    const tr = sim.traffic;
    const ti = tr as unknown as TrafficInternals;
    const ac = ti.allocAircraft();
    tr.type[ac] = typeIdx;
    tr.flight[ac] = 0;
    tr.fType[0] = typeIdx;
    tr.state[ac] = AcState.Turnaround;
    tr.standId[ac] = sim.airfield.data.stands[0].id;
    tr.x[ac] = sim.airfield.data.stands[0].x;
    tr.y[ac] = sim.airfield.data.stands[0].y;

    for (let e = 0; e < tr.net.edgeCount; e++) {
      tr.net.edgePcr[e] = midPcr;
      tr.net.edgeSurface[e] = surfaceIndex('concrete');
    }
    ti.planDeparture(ac);
    expect(tr.state[ac]).toBe(AcState.Turnaround);

    for (let e = 0; e < tr.net.edgeCount; e++) {
      tr.net.edgeSurface[e] = surfaceIndex('asphalt');
    }
    ti.planDeparture(ac);
    expect(tr.state[ac]).not.toBe(AcState.Turnaround);
  });

  it('brakes on the penultimate edge and stops cleanly at the holding line of a short/moved-hold connector', () => {
    const sim = ownedSim();
    run(sim, { type: 'buildRunway', x: 3000, y: 5000, headingDeg: 90, lengthM: 2600, code: 'C', approach: 'precision', surface: 'asphalt', tier: 2 });
    // Crossing taxiway near runway threshold: north side (y < 5000) and south side (y > 5000) share entry 0 with TODA ~2450 m.
    run(sim, { type: 'buildTaxiway', points: [{ x: 3150, y: 4810 }, { x: 3150, y: 5300 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
    // Feed from east on y = 4810 so the departure uses the north connector (190 m long).
    run(sim, { type: 'buildTaxiway', points: [{ x: 3150, y: 4810 }, { x: 3900, y: 4810 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
    expect(run(sim, { type: 'buildApron', polygon: [{ x: 3500, y: 4600 }, { x: 3900, y: 4600 }, { x: 3900, y: 4740 }, { x: 3500, y: 4740 }], surface: 'concrete', tier: 2 })).toEqual([]);
    expect(run(sim, { type: 'buildStands', x: 3700, y: 4670, headingDeg: 0, count: 1, spacingM: 45, standType: 'remote', size: 'medium' })).toEqual([]);

    const af = sim.airfield.data;
    const en = af.entries[0];
    // Move the north holding point out to 155 m so holdOnLast is short (~17 m) while the south side stays at ~90 m.
    const northHold = af.holding.find((h) => h.y < en.y)!;
    expect(run(sim, { type: 'moveHolding', runwayId: en.runwayId, taxiwayId: en.taxiwayId, side: northHold.side, distM: 155 })).toEqual([]);

    const tr = sim.traffic;
    const ti = tr as unknown as TrafficInternals;
    const typeIdx = AIRCRAFT.findIndex((a) => a.derivedForReading.code === 'C');
    const ac = ti.allocAircraft();
    tr.type[ac] = typeIdx;
    tr.flight[ac] = 0;
    tr.fType[0] = typeIdx;
    tr.state[ac] = AcState.Turnaround;
    tr.standId[ac] = af.stands[0].id;
    tr.x[ac] = af.stands[0].x;
    tr.y[ac] = af.stands[0].y;
    ti.planDeparture(ac);
    expect(tr.state[ac]).not.toBe(AcState.Turnaround);

    let sawPenultimateBraking = false;
    let prevPenultSpeed = -1;
    const lastEdge = tr.routeEdge[ac * 40 + tr.routeLen[ac] - 1];
    const northHoldInfo = tr.net.holds.find((h) => h.entryIdx === tr.entryIdx[ac] && h.edge === lastEdge);
    expect(northHoldInfo).toBeDefined();
    const expectedGoal = Math.max(0, tr.net.edgeLen[lastEdge] - (northHoldInfo!.holdDist + AIRCRAFT[typeIdx].dimensions.lengthM * 0.5));

    for (let step = 0; step < 3000 && tr.state[ac] !== AcState.Holding; step++) {
      sim.step();
      if (tr.state[ac] === AcState.TaxiOut && tr.routeIdx[ac] === tr.routeLen[ac] - 2) {
        if (prevPenultSpeed > 1 && tr.speed[ac] < prevPenultSpeed) sawPenultimateBraking = true;
        prevPenultSpeed = tr.speed[ac];
      }
    }

    expect(tr.state[ac]).toBe(AcState.Holding);
    expect(sawPenultimateBraking).toBe(true);
    expect(tr.routeIdx[ac]).toBe(tr.routeLen[ac] - 1);
    expect(tr.dist[ac]).toBeLessThanOrEqual(expectedGoal + 0.35);
    expect(tr.dist[ac]).toBeGreaterThanOrEqual(expectedGoal - 0.5);
  });

  it('extendBehind rejects edges leading to a runway node, closed edges, and edges below aircraft code', () => {
    const sim = ownedSim();
    run(sim, { type: 'buildRunway', x: 3000, y: 5000, headingDeg: 90, lengthM: 2200, code: 'C', approach: 'precision', surface: 'asphalt', tier: 2 });
    // Connector from runway (4000, 5000) to junction (4000, 5200), then straight on to (4000, 5400).
    run(sim, { type: 'buildTaxiway', points: [{ x: 4000, y: 5000 }, { x: 4000, y: 5400 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
    // Cross taxiway at (4000, 5200) to create a node there.
    run(sim, { type: 'buildTaxiway', points: [{ x: 3800, y: 5200 }, { x: 4200, y: 5200 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });

    const tr = sim.traffic;
    const ti = tr as unknown as TrafficInternals;
    const net = tr.net;

    // Find the edge from (4000, 5200) to (4000, 5400) and the edge from (4000, 5000) to (4000, 5200).
    let frontEdge = -1;
    let frontDir = 1;
    let runwayBackEdge = -1;
    for (let e = 0; e < net.edgeCount; e++) {
      const fx = net.nodeX[net.edgeFrom[e]];
      const fy = net.nodeY[net.edgeFrom[e]];
      const tx = net.nodeX[net.edgeTo[e]];
      const ty = net.nodeY[net.edgeTo[e]];
      if (Math.abs(fx - 4000) < 5 && Math.abs(tx - 4000) < 5) {
        if ((fy < 5250 && ty > 5350) || (ty < 5250 && fy > 5350)) {
          frontEdge = e;
          frontDir = fy < ty ? 1 : -1;
        }
        if ((fy < 5050 && ty > 5150) || (ty < 5050 && fy > 5150)) {
          runwayBackEdge = e;
        }
      }
    }
    expect(frontEdge).toBeGreaterThanOrEqual(0);
    expect(runwayBackEdge).toBeGreaterThanOrEqual(0);

    const typeC = AIRCRAFT.findIndex((a) => a.derivedForReading.code === 'C');
    const ac = ti.allocAircraft();
    tr.type[ac] = typeC;
    tr.state[ac] = AcState.TowBack;
    tr.routeLen[ac] = 1;
    tr.routeIdx[ac] = 0;
    tr.routeEdge[ac * 40] = frontEdge;
    tr.routeDir[ac * 40] = frontDir;
    tr.dist[ac] = 0;

    // 1. Edge behind leads to a runway node: rejected.
    expect(ti.extendBehind(ac)).toBe(false);

    // Add an intermediate node at (4000, 5100) so the edge behind (4000, 5100)-(4000, 5200) does not touch the runway.
    run(sim, { type: 'buildTaxiway', points: [{ x: 3800, y: 5100 }, { x: 4200, y: 5100 }], code: 'C', kind: 'taxiway', surface: 'asphalt', tier: 2 });
    const net2 = tr.net;
    let front2 = -1;
    let dir2 = 1;
    let midBack = -1;
    for (let e = 0; e < net2.edgeCount; e++) {
      const fx = net2.nodeX[net2.edgeFrom[e]];
      const fy = net2.nodeY[net2.edgeFrom[e]];
      const tx = net2.nodeX[net2.edgeTo[e]];
      const ty = net2.nodeY[net2.edgeTo[e]];
      if (Math.abs(fx - 4000) < 5 && Math.abs(tx - 4000) < 5) {
        if ((fy < 5250 && ty > 5350) || (ty < 5250 && fy > 5350)) {
          front2 = e;
          dir2 = fy < ty ? 1 : -1;
        }
        if ((Math.min(fy, ty) > 5050 && Math.max(fy, ty) < 5250)) {
          midBack = e;
        }
      }
    }
    expect(front2).toBeGreaterThanOrEqual(0);
    expect(midBack).toBeGreaterThanOrEqual(0);
    tr.routeLen[ac] = 1;
    tr.routeIdx[ac] = 0;
    tr.routeEdge[ac * 40] = front2;
    tr.routeDir[ac * 40] = dir2;
    tr.dist[ac] = 0;

    // 2. Closed edge behind: rejected.
    net2.edgeClosed[midBack] = 1;
    expect(ti.extendBehind(ac)).toBe(false);
    net2.edgeClosed[midBack] = 0;

    // 3. Edge below aircraft code: rejected.
    net2.edgeMaxCode[midBack] = codeIndex('A');
    expect(ti.extendBehind(ac)).toBe(false);
    net2.edgeMaxCode[midBack] = codeIndex('C');

    // 4. Valid edge behind: accepted.
    expect(ti.extendBehind(ac)).toBe(true);
    expect(tr.routeLen[ac]).toBe(2);
    expect(tr.routeEdge[ac * 40]).toBe(midBack);
  });

  it('detectDeadlocks marks >10-hop cycles, resolves two concurrent cycles, and runs stuckTicks watchdog in one call', () => {
    const sim = ownedSim();
    buildTestAirport(sim);
    const tr = sim.traffic;
    const ti = tr as unknown as TrafficInternals;

    // Allocate 12 aircraft for a >10-hop cycle (slots 0..11).
    const cycle1: number[] = [];
    for (let k = 0; k < 12; k++) {
      const ac = ti.allocAircraft();
      tr.state[ac] = AcState.Holding;
      tr.routeLen[ac] = 1;
      cycle1.push(ac);
    }
    for (let k = 0; k < 12; k++) {
      tr.waitingFor[cycle1[k]] = cycle1[(k + 1) % 12];
    }

    ti.detectDeadlocks();
    for (const ac of cycle1) {
      expect(ti.deadlockUntil[ac]).toBe(ti.tick + 600);
    }

    // Reset and test two concurrent cycles + stuckTicks watchdog in one detectDeadlocks call.
    for (const ac of cycle1) {
      tr.waitingFor[ac] = -1;
      ti.deadlockUntil[ac] = 0;
      tr.yieldUntil[ac] = 0;
      tr.stuckTicks[ac] = 0;
    }
    const deadlocksBefore = tr.deadlocks;

    // Cycle A: 0 -> 1 -> 0
    tr.waitingFor[cycle1[0]] = cycle1[1];
    tr.waitingFor[cycle1[1]] = cycle1[0];
    // Cycle B: 2 -> 3 -> 2
    tr.waitingFor[cycle1[2]] = cycle1[3];
    tr.waitingFor[cycle1[3]] = cycle1[2];
    // Stuck aircraft 4 (no wait cycle, just stuckTicks > 9000)
    tr.stuckTicks[cycle1[4]] = 9500;

    ti.detectDeadlocks();

    expect(tr.deadlocks).toBe(deadlocksBefore + 3);
    expect(ti.deadlockUntil[cycle1[0]]).toBe(ti.tick + 600);
    expect(ti.deadlockUntil[cycle1[1]]).toBe(ti.tick + 600);
    expect(ti.deadlockUntil[cycle1[2]]).toBe(ti.tick + 600);
    expect(ti.deadlockUntil[cycle1[3]]).toBe(ti.tick + 600);
    expect(tr.stuckTicks[cycle1[4]]).toBe(0);
    expect(tr.yieldUntil[cycle1[4]]).toBe(ti.tick + 400);
  });
});
