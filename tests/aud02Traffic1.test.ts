import { describe, expect, it } from 'vitest';
import { AcState, FlState, MAX_AIRCRAFT, type Traffic } from '@sim/ops/traffic';
import type { AirfieldPayload } from '@shared/airfield';
import { buildTestAirport, ownedSim, run } from './helpers';

interface TrafficInternals {
  af: AirfieldPayload;
  rsvCat: Int8Array;
  rsvStart: Int32Array;
  rsvEnd: Int32Array;
  entryInbound: Int32Array;
  entryDeparting: Int32Array;
  entryCounted: Uint8Array;
  placeOnRunway(i: number): void;
  removeAircraft(i: number, why: string): void;
  tryClearDeparture(i: number): void;
  beginTakeoff(i: number): void;
  trySpawnArrival(f: number): void;
  reserve(r: number, start: number, end: number, cat: number): number;
  slotFree(r: number, start: number, end: number, cat: number): boolean;
  rebuildActive(): void;
}

function internals(tr: Traffic): TrafficInternals {
  return tr as unknown as TrafficInternals;
}

function clonePayloadWithoutRunway(af: AirfieldPayload, runwayId: number): AirfieldPayload {
  return {
    ...af,
    version: af.version + 1,
    runways: af.runways.filter((r) => r.id !== runwayId),
    entries: af.entries.filter((e) => e.runwayId !== runwayId),
  };
}

function clonePayloadWithoutEntry(af: AirfieldPayload, entryIdx: number): AirfieldPayload {
  return {
    ...af,
    version: af.version + 1,
    entries: af.entries.filter((_, idx) => idx !== entryIdx),
  };
}

describe('AUD-02 Slice 3 traffic fixes', () => {
  it('does not skip the next aircraft in activeList when removing during setAirfield', () => {
    const sim = ownedSim('AUD02-01');
    buildTestAirport(sim);
    run(sim, { type: 'buildRunway', x: 3000, y: 3600, headingDeg: 90, lengthM: 2600, code: 'C', approach: 'precision', surface: 'asphalt', tier: 2 });
    const tr = sim.traffic;
    const priv = internals(tr);
    const rw1 = priv.af.runways[0];

    // Place two active aircraft on runway 1, which will both be lost when runway 1 is removed.
    for (const i of [0, 1]) {
      tr.active[i] = 1;
      tr.state[i] = AcState.Takeoff;
      tr.rwyIdx[i] = 0;
      tr.rwyDir[i] = 1;
      tr.rwyS[i] = 100;
      tr.type[i] = 0;
      tr.flight[i] = tr.scheduleArrival(0, 100, 0, 100);
      tr.fAc[tr.flight[i]] = i;
      tr.fState[tr.flight[i]] = FlState.Departing;
    }
    priv.rebuildActive();
    expect(tr.count).toBe(2);

    tr.setAirfield(clonePayloadWithoutRunway(priv.af, rw1.id));

    expect(tr.active[0]).toBe(0);
    expect(tr.active[1]).toBe(0);
    expect(tr.count).toBe(0);
  });

  it('does not skip the next aircraft in activeList when removing during update', () => {
    const sim = ownedSim('AUD02-02');
    buildTestAirport(sim);
    const tr = sim.traffic;
    const priv = internals(tr);
    const rw = priv.af.runways[0];

    // Aircraft 0 completes takeoff on this tick and is removed; aircraft 1 is next in activeList.
    tr.active[0] = 1;
    tr.state[0] = AcState.Takeoff;
    tr.rwyIdx[0] = 0;
    tr.rwyDir[0] = 1;
    tr.rwyS[0] = rw.lengthM + 1600;
    tr.speed[0] = 60;
    tr.type[0] = 0;

    tr.active[1] = 1;
    tr.state[1] = AcState.Approach;
    tr.rwyIdx[1] = 0;
    tr.rwyDir[1] = 1;
    tr.rwyS[1] = -2000;
    tr.rwyExitS[1] = 1200;
    tr.entryIdx[1] = 0;
    tr.type[1] = 0;
    const sBefore = tr.rwyS[1];

    priv.rebuildActive();
    tr.update(10);

    expect(tr.active[0]).toBe(0);
    expect(tr.rwyS[1]).toBeGreaterThan(sBefore);
  });

  it('removes departing ground aircraft with lost and frees rsvCat when runway or entry is deleted', () => {
    for (const mode of ['deleteRunway', 'deleteEntry'] as const) {
      for (const state of [AcState.Pushback, AcState.TaxiOut, AcState.Holding, AcState.LineUp] as const) {
        const sim = ownedSim(`AUD02-03-${mode}-${state}`);
        buildTestAirport(sim);
        const tr = sim.traffic;
        const priv = internals(tr);
        const af = priv.af;
        const entryIdx = 0;
        const en = af.entries[entryIdx];
        const rwyIdx = af.runways.findIndex((r) => r.id === en.runwayId);
        const rw = af.runways[rwyIdx];

        const f = tr.scheduleArrival(0, 100, 0, 100);
        const ac = 0;
        tr.active[ac] = 1;
        tr.state[ac] = state;
        tr.type[ac] = 0;
        tr.flight[ac] = f;
        tr.fAc[f] = ac;
        tr.fState[f] = FlState.Departing;
        tr.rwyIdx[ac] = rwyIdx;
        tr.rwyDir[ac] = 1;
        tr.entryIdx[ac] = entryIdx;
        tr.goalX[ac] = en.x;
        tr.goalY[ac] = en.y;

        if (state === AcState.Pushback) {
          const st = af.stands[0];
          tr.standId[ac] = st.id;
          tr.x[ac] = st.x;
          tr.y[ac] = st.y;
          tr.heading[ac] = (st.headingDeg * Math.PI) / 180;
        } else {
          tr.x[ac] = en.x;
          tr.y[ac] = en.y + 40;
          tr.heading[ac] = -Math.PI / 2;
        }

        let slot = -1;
        if (state === AcState.LineUp) {
          slot = priv.reserve(rwyIdx, 0, 500, 0);
          expect(slot).toBeGreaterThanOrEqual(0);
          tr.rwySlot[ac] = slot;
        }
        priv.rebuildActive();

        const nextAf = mode === 'deleteRunway' ? clonePayloadWithoutRunway(af, rw.id) : clonePayloadWithoutEntry(af, entryIdx);
        tr.setAirfield(nextAf);
        // Step several ticks so Holding/LineUp would have attempted clearance/takeoff if left alive.
        for (let t = 1; t <= 20; t++) tr.update(t);

        const ev: string[] = [];
        sim.drainEvents(ev);
        expect(tr.active[ac]).toBe(0);
        expect(tr.fState[f]).toBe(FlState.Done);
        if (slot >= 0) {
          if (mode === 'deleteEntry') expect(priv.rsvCat[slot]).toBe(-1);
          expect(tr.rwySlot[ac]).toBe(-1);
        }
        expect(ev.some((e) => e.startsWith('flightLost|'))).toBe(true);
      }
    }

    // Direct guards in tryClearDeparture and beginTakeoff if entryIdx or rwyIdx becomes invalid.
    const sim = ownedSim('AUD02-03-direct');
    buildTestAirport(sim);
    const tr = sim.traffic;
    const priv = internals(tr);
    tr.active[0] = 1;
    tr.state[0] = AcState.Holding;
    tr.rwyIdx[0] = 0;
    tr.entryIdx[0] = -1;
    priv.rebuildActive();
    priv.tryClearDeparture(0);
    expect(tr.active[0]).toBe(0);

    tr.active[1] = 1;
    tr.state[1] = AcState.LineUp;
    tr.rwyIdx[1] = 0;
    tr.entryIdx[1] = -1;
    priv.rebuildActive();
    priv.beginTakeoff(1);
    expect(tr.active[1]).toBe(0);
  });

  it('restores entryInbound, entryDeparting, and entryCounted after setAirfield', () => {
    const sim = ownedSim('AUD02-04');
    buildTestAirport(sim);
    const tr = sim.traffic;
    const priv = internals(tr);
    const af = priv.af;
    expect(af.entries.length).toBeGreaterThanOrEqual(2);

    // Find an entry on runway 0 that lies on the rapid exit or connector near the middle/start.
    const depEntry = 0;
    const depEn = af.entries[depEntry];
    const depRwy = af.runways.findIndex((r) => r.id === depEn.runwayId);

    // Departing aircraft in TaxiOut heading to depEntry.
    const dep = 0;
    tr.active[dep] = 1;
    tr.state[dep] = AcState.TaxiOut;
    tr.type[dep] = 0;
    tr.rwyIdx[dep] = depRwy;
    tr.rwyDir[dep] = 1;
    tr.entryIdx[dep] = depEntry;
    tr.goalX[dep] = depEn.x;
    tr.goalY[dep] = depEn.y;
    tr.x[dep] = depEn.x;
    tr.y[dep] = depEn.y + 80;
    tr.heading[dep] = -Math.PI / 2;
    priv.entryDeparting[depEntry] = 1;
    priv.entryCounted[dep] = 2;

    // Arrival in Approach assigned to a different entry (arrEntry).
    const arrEntry = 1;
    const arrEn = af.entries[arrEntry];
    const arrRwy = af.runways.findIndex((r) => r.id === arrEn.runwayId);
    const arrRw = af.runways[arrRwy];
    const arr = 1;
    tr.active[arr] = 1;
    tr.state[arr] = AcState.Approach;
    tr.type[arr] = 0;
    tr.standId[arr] = af.stands[0].id;
    tr.rwyIdx[arr] = arrRwy;
    tr.rwyDir[arr] = 1;
    tr.rwyS[arr] = -2000;
    tr.rwyExitS[arr] = Math.hypot(arrEn.x - arrRw.x1, arrEn.y - arrRw.y1);
    tr.entryIdx[arr] = arrEntry;
    priv.entryInbound[arrEntry] = 1;
    priv.entryCounted[arr] = 1;

    // TaxiIn aircraft still on edge 0 (the exit connector of entry taxiEntry).
    const taxiEntry = af.entries.length > 2 ? 2 : arrEntry;
    const taxiEn = af.entries[taxiEntry];
    const taxiNode = tr.network.entryNode[taxiEntry];
    let exitEdge = -1;
    let exitDir: 1 | -1 = 1;
    for (let p = tr.network.adjStart[taxiNode]; p < tr.network.adjStart[taxiNode + 1]; p++) {
      const e = tr.network.adjEdge[p];
      if (tr.network.edgeKind[e] !== 0) {
        exitEdge = e;
        exitDir = tr.network.edgeFrom[e] === taxiNode ? 1 : -1;
        break;
      }
    }
    expect(exitEdge).toBeGreaterThanOrEqual(0);
    const taxiAc = 2;
    tr.active[taxiAc] = 1;
    tr.state[taxiAc] = AcState.TaxiIn;
    tr.type[taxiAc] = 0;
    tr.standId[taxiAc] = af.stands[1].id;
    tr.goalX[taxiAc] = af.stands[1].x;
    tr.goalY[taxiAc] = af.stands[1].y;
    tr.routeEdge[taxiAc * 40] = exitEdge;
    tr.routeDir[taxiAc * 40] = exitDir;
    tr.routeLen[taxiAc] = 1;
    tr.routeIdx[taxiAc] = 0;
    tr.entryIdx[taxiAc] = taxiEntry;
    tr.x[taxiAc] = taxiEn.x;
    tr.y[taxiAc] = taxiEn.y + 10;
    tr.heading[taxiAc] = Math.PI / 2;
    priv.entryInbound[taxiEntry]++;
    priv.entryCounted[taxiAc] = 1;

    priv.rebuildActive();

    // Perform an airfield edit that adds an unrelated taxiway, forcing setAirfield to rebuild & reset counters.
    run(sim, {
      type: 'buildTaxiway',
      points: [{ x: 4500, y: 5420 }, { x: 4500, y: 5600 }],
      code: 'C',
      kind: 'taxiway',
      surface: 'asphalt',
      tier: 1,
    });

    expect(priv.entryCounted[dep]).toBe(2);
    expect(priv.entryDeparting[tr.entryIdx[dep]]).toBe(1);
    expect(priv.entryCounted[arr]).toBe(1);
    expect(priv.entryInbound[tr.entryIdx[arr]]).toBeGreaterThanOrEqual(1);
    expect(priv.entryCounted[taxiAc]).toBe(1);
    expect(priv.entryInbound[tr.entryIdx[taxiAc]]).toBeGreaterThanOrEqual(1);

    // An incoming arrival must not select the entry occupied by the departing aircraft.
    const f = tr.scheduleArrival(0, 100, 0, 100);
    priv.trySpawnArrival(f);
    const spawned = tr.fAc[f];
    if (spawned >= 0) {
      expect(tr.entryIdx[spawned]).not.toBe(tr.entryIdx[dep]);
    }
  });

  it('frees rsvCat on removeAircraft and when trySpawnArrival runs out of aircraft slots', () => {
    const sim = ownedSim('AUD02-05');
    buildTestAirport(sim);
    const tr = sim.traffic;
    const priv = internals(tr);

    // Fill all 8 slots on runway 0, with slot 0 owned by aircraft 0.
    const slots: number[] = [];
    for (let k = 0; k < 8; k++) {
      const s = priv.reserve(0, 100, 600, 0);
      expect(s).toBeGreaterThanOrEqual(0);
      slots.push(s);
    }
    expect(priv.reserve(0, 100, 600, 0)).toBe(-1);

    tr.active[0] = 1;
    tr.state[0] = AcState.Approach;
    tr.rwyIdx[0] = 0;
    tr.rwySlot[0] = slots[0];
    tr.type[0] = 0;
    priv.rebuildActive();

    priv.removeAircraft(0, 'lost');

    expect(priv.rsvCat[slots[0]]).toBe(-1);
    expect(tr.rwySlot[0]).toBe(-1);
    expect(priv.slotFree(0, 100, 600, 0)).toBe(false);
    // Clear the other 7 slots and verify slots[0] is immediately reusable via reserve.
    for (let k = 1; k < 8; k++) priv.rsvCat[slots[k]] = -1;
    const reused = priv.reserve(0, 100, 600, 0);
    expect(reused).toBe(slots[0]);

    // Now test trySpawnArrival when all MAX_AIRCRAFT slots are occupied.
    for (let k = 0; k < 8; k++) priv.rsvCat[k] = -1;
    for (let i = 0; i < MAX_AIRCRAFT; i++) tr.active[i] = 1;
    priv.rebuildActive();

    const f = tr.scheduleArrival(0, 50, 0, 100);
    priv.trySpawnArrival(f);
    expect(tr.fAc[f]).toBe(-1);
    for (let k = 0; k < priv.rsvCat.length; k++) {
      expect(priv.rsvCat[k]).toBe(-1);
    }
  });
});
