import { describe, expect, it } from 'vitest';
import { AIRCRAFT } from '@data/aircraft';
import { GSE_INDEX } from '@data/index';
import { AcState, MAX_AIRCRAFT, type Traffic } from '@sim/ops/traffic';
import { Gse, WORK_STATE, type BagTrips, type GseHost } from '@sim/vehicles/gse';
import type { RoadNet } from '@sim/vehicles/roads';

const A320 = AIRCRAFT.findIndex((a) => a.id === 'a320neo');

function makeRig() {
  const traffic = {
    state: new Uint8Array(MAX_AIRCRAFT),
    flight: new Int32Array(MAX_AIRCRAFT).fill(-1),
    timer: new Int32Array(MAX_AIRCRAFT),
    tasked: new Uint8Array(MAX_AIRCRAFT),
    type: new Uint8Array(MAX_AIRCRAFT),
    x: new Float64Array(MAX_AIRCRAFT),
    y: new Float64Array(MAX_AIRCRAFT),
    heading: new Float64Array(MAX_AIRCRAFT),
    taxiOnEdges: () => false,
  } as unknown as Traffic;

  const roads = {
    version: 1,
    standCount: 1,
    // Route 0: stand 0 from depot; route 1: stand 0 from catering unit (nS + s).
    standRoad: new Uint8Array([1, 1]),
    standBay: new Int32Array([-1]),
    ptNode: new Int32Array([0, 1, 1, 0, 2, 1, 1, 2]),
    ptX: new Float64Array([560, 530, 530, 560, 570, 530, 530, 570]),
    ptY: new Float64Array([500, 500, 500, 500, 500, 500, 500, 500]),
    ptStep: new Float64Array([1, 1, 1, 1, 1, 1, 1, 1]),
    nodeHoldM: new Float64Array([0, 0, 0]),
    nodeOwner: new Int32Array([-1, -1, -1]),
    nodeCrossSlot: new Int32Array([-1, -1, -1]),
    crossMark: new Int32Array(0),
    inStart: new Int32Array([0, 4]),
    inLen: new Int32Array([2, 2]),
    outStart: new Int32Array([2, 6]),
    outLen: new Int32Array([2, 2]),
    connDepthM: new Float64Array([5]),
    graph: {
      nodeX: new Float64Array([560, 530, 570]),
      nodeY: new Float64Array([500, 500, 500]),
      standConn: new Int32Array([1]),
    },
    isUnitRoute: (r: number) => r >= roads.standCount,
    tripOk: () => false,
    bayRoute: () => -1,
    depotBayRoute: () => -1,
    bayConnected: () => false,
  };

  const ownedCount = new Int32Array(16).fill(10);
  let unitTrucks = 0;

  const host: GseHost = {
    roads: roads as unknown as RoadNet,
    standIndexOf: (a: number) => (a === 0 ? 0 : -1),
    cartsFor: () => 2,
    owned: (kind: number) => ownedCount[kind],
    cateringTrucks: () => unitTrucks,
    upgradesOf: () => 0,
    boardingOf: () => 0,
  };

  const gse = new Gse(traffic, host);
  return {
    traffic,
    roads,
    ownedCount,
    setUnitTrucks: (n: number) => {
      unitTrucks = n;
    },
    host,
    gse,
  };
}

describe('AUD-02 GSE fixes', () => {
  it('dispatches a new departure train when a second flight reuses (a=0, f=0)', () => {
    const rig = makeRig();
    let readyFlag = false;
    let unloadFlag = false;
    let serial = 1;
    const trips: BagTrips = {
      frame: () => ({ ox: 560, oy: 470, ax: 1, ay: 0, nx: 0, ny: 1, widthM: 12, slots: 2 }),
      serialOf: () => serial,
      ready: () => readyFlag,
      unloadDone: () => unloadFlag,
      bags: () => 1,
      pickUp: () => {},
      putBack: () => {},
      dropOff: () => true,
    };
    rig.roads.tripOk = () => true;
    rig.roads.standBay = new Int32Array([0]);
    rig.roads.depotBayRoute = () => 0;
    rig.roads.bayRoute = () => 0;
    rig.roads.bayConnected = () => true;
    rig.host.trips = trips;

    const setupFlight = (f: number) => {
      rig.traffic.type[0] = A320;
      rig.traffic.x[0] = 500;
      rig.traffic.y[0] = 500;
      rig.traffic.heading[0] = 0;
      rig.traffic.flight[0] = f;
      rig.traffic.tasked[0] = 1;
      rig.traffic.timer[0] = 3000;
      rig.traffic.state[0] = AcState.Turnaround;
      rig.gse.turns = { vehDone: new Uint8Array(MAX_AIRCRAFT), flightOf: new Int32Array(MAX_AIRCRAFT).fill(f) };
    };

    setupFlight(0);
    let sentArr = false;
    let depTrain1 = false;
    for (let t = 0; t < 1500; t++) {
      rig.gse.update();
      if (!sentArr && (rig.gse.dockedMask[0] & (1 << GSE_INDEX.tractor)) !== 0) {
        unloadFlag = true;
        readyFlag = true;
        sentArr = rig.gse.sendArrival(0, serial);
      }
      if (sentArr) {
        for (let v = 0; v < 1024; v++) {
          if (rig.gse.active[v] === 1 && rig.gse.kind[v] === GSE_INDEX.tractor && rig.gse.state[v] === 5) depTrain1 = true;
        }
      }
      if (depTrain1) break;
    }
    expect(sentArr).toBe(true);
    expect(depTrain1).toBe(true);

    // First flight finishes and leaves turnaround.
    rig.traffic.state[0] = AcState.Pushback;
    for (let t = 0; t < 600; t++) rig.gse.update();
    rig.traffic.state[0] = AcState.TaxiOut;
    rig.traffic.flight[0] = -1;
    for (let t = 0; t < 600; t++) rig.gse.update();

    // Second flight reuses (a=0, f=0).
    serial = 2;
    unloadFlag = false;
    readyFlag = false;
    sentArr = false;
    let depTrain2 = false;
    setupFlight(0);
    for (let t = 0; t < 1500; t++) {
      rig.gse.update();
      if (!sentArr && (rig.gse.dockedMask[0] & (1 << GSE_INDEX.tractor)) !== 0) {
        unloadFlag = true;
        readyFlag = true;
        sentArr = rig.gse.sendArrival(0, serial);
      }
      if (sentArr) {
        for (let v = 0; v < 1024; v++) {
          if (rig.gse.active[v] === 1 && rig.gse.kind[v] === GSE_INDEX.tractor && rig.gse.state[v] === 5) depTrain2 = true;
        }
      }
      if (depTrain2) break;
    }
    expect(sentArr).toBe(true);
    expect(depTrain2).toBe(true);
  });

  it('onRoadsRebuilt moves a RoadIn vehicle off RoadIn with finite pose when front[a] is occupied', () => {
    const rig = makeRig();
    rig.traffic.type[0] = A320;
    rig.traffic.x[0] = 500;
    rig.traffic.y[0] = 500;
    rig.traffic.heading[0] = 0;
    rig.traffic.flight[0] = 1;
    rig.traffic.timer[0] = 3000;
    rig.traffic.state[0] = AcState.Turnaround;

    let drivingV = -1;
    let roadInV = -1;
    for (let t = 0; t < 400; t++) {
      rig.gse.update();
      drivingV = -1;
      roadInV = -1;
      for (let v = 0; v < 1024; v++) {
        if (rig.gse.active[v] === 0 || rig.gse.owner[v] !== 0) continue;
        if (rig.gse.state[v] === 1 && drivingV < 0) drivingV = v;
        if (rig.gse.state[v] === 5 && roadInV < 0) roadInV = v;
      }
      if (drivingV >= 0 && roadInV >= 0) break;
    }
    expect(drivingV).toBeGreaterThanOrEqual(0);
    expect(roadInV).toBeGreaterThanOrEqual(0);

    // Rebuild the road net with empty/shrunk arrays so any stale RoadIn index would produce NaN.
    rig.roads.version++;
    rig.roads.ptNode = new Int32Array(0);
    rig.roads.ptX = new Float64Array(0);
    rig.roads.ptY = new Float64Array(0);
    rig.roads.ptStep = new Float64Array(0);
    rig.roads.standRoad = new Uint8Array([0]);

    rig.gse.update();

    expect(rig.gse.state[roadInV]).not.toBe(5);
    expect(Number.isFinite(rig.gse.x[roadInV])).toBe(true);
    expect(Number.isFinite(rig.gse.y[roadInV])).toBe(true);
    expect(Number.isFinite(rig.gse.heading[roadInV])).toBe(true);

    for (let t = 0; t < 400; t++) {
      rig.gse.update();
      expect(Number.isFinite(rig.gse.x[roadInV])).toBe(true);
      expect(Number.isFinite(rig.gse.y[roadInV])).toBe(true);
      expect(Number.isFinite(rig.gse.heading[roadInV])).toBe(true);
      if (rig.gse.state[roadInV] === WORK_STATE) break;
    }
    expect(rig.gse.state[roadInV]).toBe(WORK_STATE);
  });

  it('fromUnit decrements outUnit instead of out[CATERING] even after stands are added before free(v)', () => {
    const rig = makeRig();
    rig.ownedCount[GSE_INDEX.catering] = 0;
    rig.setUnitTrucks(1);

    rig.traffic.type[0] = A320;
    rig.traffic.x[0] = 500;
    rig.traffic.y[0] = 500;
    rig.traffic.heading[0] = 0;
    rig.traffic.flight[0] = 1;
    rig.traffic.timer[0] = 3000;
    rig.traffic.state[0] = AcState.Turnaround;

    let catV = -1;
    for (let t = 0; t < 1500 && catV < 0; t++) {
      rig.gse.update();
      for (let v = 0; v < 1024; v++) {
        if (rig.gse.active[v] === 1 && rig.gse.kind[v] === GSE_INDEX.catering) catV = v;
      }
    }
    expect(catV).toBeGreaterThanOrEqual(0);
    expect((rig.gse.saveState() as { outUnit: number }).outUnit).toBe(1);

    // Add a stand so standCount increases from 1 to 2, shifting isUnitRoute threshold.
    rig.roads.standCount = 2;
    rig.roads.standRoad = new Uint8Array([1, 1, 1, 1]);
    rig.roads.version++;

    rig.traffic.state[0] = AcState.Pushback;
    for (let t = 0; t < 1500; t++) rig.gse.update();

    expect((rig.gse.saveState() as { outUnit: number }).outUnit).toBe(0);

    // A second flight can still spawn the catering truck from the unit.
    rig.traffic.flight[0] = 2;
    rig.traffic.timer[0] = 3000;
    rig.traffic.state[0] = AcState.Turnaround;
    let catV2 = -1;
    for (let t = 0; t < 1500 && catV2 < 0; t++) {
      rig.gse.update();
      for (let v = 0; v < 1024; v++) {
        if (rig.gse.active[v] === 1 && rig.gse.kind[v] === GSE_INDEX.catering) catV2 = v;
      }
    }
    expect(catV2).toBeGreaterThanOrEqual(0);
  });

  it('turned-back tractor with busy front[a] clears outN and never crosses the aircraft along outX/outY', () => {
    const rig = makeRig();
    rig.host.cartsFor = () => 0;
    // Route 0: in [590 -> 530], out [530 -> 535 -> 590] with slow first leg so leaving SIDE_L holds front[0].
    rig.roads.ptNode = new Int32Array([0, 1, 1, 1, 0]);
    rig.roads.ptX = new Float64Array([590, 530, 530, 535, 590]);
    rig.roads.ptY = new Float64Array([500, 500, 500, 500, 500]);
    rig.roads.ptStep = new Float64Array([1, 1, 0.1, 0.1, 1]);
    rig.roads.nodeHoldM = new Float64Array([0, 0]);
    rig.roads.nodeOwner = new Int32Array([-1, -1]);
    rig.roads.nodeCrossSlot = new Int32Array([-1, -1]);
    rig.roads.inStart = new Int32Array([0]);
    rig.roads.inLen = new Int32Array([2]);
    rig.roads.outStart = new Int32Array([2]);
    rig.roads.outLen = new Int32Array([3]);
    rig.roads.standRoad = new Uint8Array([1, 0]);
    rig.roads.graph.nodeX = new Float64Array([590, 530]);
    rig.roads.graph.nodeY = new Float64Array([500, 500]);

    rig.traffic.type[0] = A320;
    rig.traffic.x[0] = 500;
    rig.traffic.y[0] = 500;
    rig.traffic.heading[0] = 0;
    rig.traffic.flight[0] = 1;
    rig.traffic.timer[0] = 3000;
    rig.traffic.state[0] = AcState.Turnaround;

    // Wait until tractor just spawned on RoadIn (x > 570) and at least one SIDE_L vehicle is docked in Work.
    let tractor = -1;
    for (let t = 0; t < 1500; t++) {
      rig.gse.update();
      tractor = -1;
      let sideLDocked = false;
      for (let v = 0; v < 1024; v++) {
        if (rig.gse.active[v] === 0) continue;
        if (rig.gse.kind[v] === GSE_INDEX.tractor && rig.gse.state[v] === 5 && rig.gse.x[v] > 570) tractor = v;
        if ((rig.gse.kind[v] === GSE_INDEX.gpu || rig.gse.kind[v] === GSE_INDEX.refueller) && rig.gse.state[v] === WORK_STATE) sideLDocked = true;
      }
      if (tractor >= 0 && sideLDocked) break;
    }
    expect(tractor).toBeGreaterThanOrEqual(0);

    // Trigger Pushback: tractor gets turnBack=1 while SIDE_L leaves through front[0] slowly along RoadOut.
    rig.traffic.state[0] = AcState.Pushback;

    let minTractorX = Infinity;
    for (let t = 0; t < 600 && rig.gse.active[tractor] === 1; t++) {
      rig.gse.update();
      if (rig.gse.active[tractor] === 1) minTractorX = Math.min(minTractorX, rig.gse.x[tractor]);
    }
    expect(minTractorX).toBeGreaterThan(520);
  });
});
