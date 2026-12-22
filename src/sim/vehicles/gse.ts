import { AIRCRAFT, SPRITE_BASES, standGeometry } from '@data/aircraft';
import { BAGGAGE, GROUND, GSE, GSE_INDEX, type GseSpec } from '@data/index';
import { STAND_UPGRADE } from '@shared/airfield';
import { aircraftBoundary, footprintClash, footprintSpecSchema, type AircraftBoundary, type Poly } from '@shared/aircraftFootprint';
import type { Pt } from '@shared/geom';
import { bayPoint, type BayFrame } from '@shared/baggageNodes';
import { gameSecondsToTicks } from '@shared/time';
import { followHitch, type TowPose } from '@shared/trailer';
import { atan2Det, cosLut, PI, sinLut } from '@shared/trig';
import { AcState, MAX_AIRCRAFT, type Traffic } from '../ops/traffic';
import type { RoadNet } from './roads';
import { foldInts, foldU32 } from '../hash';
import { packTyped, unpackInto, unpackTyped } from '../save/pack';

export const MAX_VEHICLES = 1024;

/** Vehicle life cycle. */
const Drive = 1;
const Work = 2;
/** Life cycle state of a vehicle at its dock, for tests that read the pose there. */
export const WORK_STATE = Work;
const Leave = 3;
const Attached = 4;
/** On the service road from the depot to the stand connection point, and back. */
const RoadIn = 5;
const RoadOut = 6;
/** A cart towed behind the vehicle in `lead`. */
const Towed = 7;
/**
 * A baggage train at a bay (T78): waiting at the road connection point for a free slot, turning along the bay face,
 * reversing into its slot with the carts led from the rear, loading or unloading there, and driving out to the road.
 */
const BayWait = 8;
const BayIn = 9;
const BayRev = 10;
const BayWork = 11;
const BayOut = 12;

/** Trip of a baggage train (T78): none, arriving bags from the stand to the bay, departing bags from the bay to the stand. */
const TRIP_ARR = 1;
const TRIP_DEP = 2;
/** Leg of a trip: on the road to the bay, at the bay, on the road from the bay, docked or driving to the dock at the stand. */
const LEG_TO_BAY = 0;
const LEG_AT_BAY = 1;
const LEG_FROM_BAY = 2;
const LEG_STAND = 3;
/** Cosine and sine of 30 and 60 degrees, for the arcs of a bay approach. */
const C30 = 0.8660254037844386;
const S30 = 0.5;

/** Meters per tick on the apron lanes and stand paths, and over the last meters to the dock (D17). */
const APRON_STEP_M = (GROUND.apronLane.speedKmh / 3.6) * 0.1;
const SLOW_STEP_M = (GROUND.approach.speedKmh / 3.6) * 0.1;

/** Most waypoints of a stand path: the strip point, staging, up to three detour points and the dock. */
const MAX_WP = 8;
/** Gap a vehicle keeps from the aircraft hard footprint, in meters. Matches the clash check default. */
const CLEARANCE_M = 0.5;
/** Spacing of the clash samples along each leg of a drive, in meters. */
const SAMPLE_M = 0.5;
/**
 * Lateral gap from the aircraft outline to a parked vehicle. The clash buffer is an octagon whose
 * vertices sit at CLEARANCE_M / cos(PI / 8), so its reach across a flat side is that far, not CLEARANCE_M.
 * The extra 1 cm keeps a parked vehicle clear of that edge under floating point rounding.
 */
const GAP_M = CLEARANCE_M / cosLut(PI / 8) + 0.01;
/** Distance of the pushback tug centre ahead of the nose, in meters. */
const TUG_AHEAD_M = 3;
/** How far a vehicle looks ahead for one to follow on a road, in meters. */
const FOLLOW_LOOK_M = 16;
/** How far behind the tail a train turns in to its dock line, in meters. */
const TRAIN_AFT_M = 8;
/** How far forward a leaving train may angle out from its dock, tried in order until the drive is clear, in meters. */
const TRAIN_LEAVE_RISE_M = [6, 3];
/** Longest cart train behind a tractor, hitches included, in meters. */
const TRAIN_MAX_M = GROUND.cartsPerTrain.xl * (GSE[GSE_INDEX.cart].lengthM + GROUND.train.hitchGapM);
/** How far inside the stand's top edge the stand path begins, in meters. */
const STAND_EDGE_IN_M = 2.5;
/** Ticks before the end of a turnaround at which the crew leaves. */
const CLEAR_LEAD_TICKS = GROUND.crewClearLeadS * 10;
/** Ticks a vehicle waits for a junction before it drives on regardless, so two vehicles never lock each other. */
const NODE_PATIENCE = 300;
/** Depot exit must be this clear of other vehicles before the next one leaves, in meters. */
const EXIT_CLEAR_M = 12;

const TUG = GSE_INDEX.tug;
const GPU = GSE_INDEX.gpu;
const REFUELLER = GSE_INDEX.refueller;
const DISPENSER = GSE_INDEX.dispenser;
const BELT = GSE_INDEX.beltloader;
const TRACTOR = GSE_INDEX.tractor;
const CART = GSE_INDEX.cart;
const CATERING = GSE_INDEX.catering;
const STAIRS = GSE_INDEX.stairs;
const CART_ARM = GROUND.train.hitchGapM + GSE[CART].lengthM / 2;

/**
 * Order in which crews drive in on each side, and in which docks claim their lateral place, inboard first.
 * A dock that would overlap an earlier one on its side is pushed outboard of it, so a straight drive in
 * never passes a parked vehicle. The kind index is the saved fleet index, so gse.json order cannot carry this.
 * Carts claim their place but never drive alone: they come towed behind the tractor (T60).
 * The dispenser takes the refueller's place: an aircraft gets one or the other, by its stand's hydrant pit (T66).
 */
const DOCK_ORDER = [BELT, TRACTOR, CART, CATERING, GPU, STAIRS, REFUELLER, DISPENSER];

const TYPES = AIRCRAFT.length;
const KINDS = GSE.length;

/** Aircraft side of each docking kind: 0 for the right, 1 for the left. */
const SIDE_R = 0;
const SIDE_L = 1;
const sideOf = new Uint8Array(KINDS);
for (let k = 0; k < KINDS; k++) sideOf[k] = GSE[k].dock?.side === 'L' ? SIDE_L : SIDE_R;

/**
 * Drive paths per (type, kind) in the aircraft local frame, nose at y = 0 and aft positive, built
 * once on first use. A path is the staging point, then the dock, with detour points when the
 * straight drive would clash. Its dock heading is relative to the aircraft heading.
 * The tractor's train has its own arrival and leave paths, round the tail in and forward out.
 */
const pathX = new Float64Array(TYPES * KINDS * MAX_WP);
const pathY = new Float64Array(TYPES * KINDS * MAX_WP);
const pathN = new Uint8Array(TYPES * KINDS);
const dockRel = new Float64Array(TYPES * KINDS);
const trainOutX = new Float64Array(TYPES * MAX_WP);
const trainOutY = new Float64Array(TYPES * MAX_WP);
const trainOutN = new Uint8Array(TYPES);
/** Kinds in the turnaround crew of each type, one bit per kind. */
const crewMask = new Uint32Array(TYPES);
let pathsReady = false;

/** What the trains read from and tell the baggage system (T78). */
export interface BagTrips {
  /** Truck edge frame of bay b, its index in `af.bayAnchors`, or null when the bay is gone. */
  frame(b: number): BayFrame | null;
  /** Flight serial of the aircraft's current flight, 0 when it has none. */
  serialOf(a: number): number;
  /** True once the departure bags of the aircraft's flight are all in the bay, or the late bag hold has run out. */
  ready(a: number): boolean;
  /** True once the unload task of the aircraft's turnaround is done. */
  unloadDone(a: number): boolean;
  /** Bags of the serial a train moves at the bay now: on the train for arrivals, staged in the bay for departures. */
  bags(serial: number, arrival: boolean): number;
  /** The departure bags staged in the bay go onto the train. */
  pickUp(serial: number): void;
  /** The departure bags on a train that will not reach the stand go back to the bay. */
  putBack(serial: number): void;
  /** The arrival bags on the train go into the bay; false while the bay has no room, unless forced. */
  dropOff(serial: number, force: boolean): boolean;
}

/** Hooks the vehicles read from the rest of the sim: the road net, the stand of an aircraft, carts per train and the fleet. */
export interface GseHost {
  roads: RoadNet;
  /** Stand index the aircraft is parked on, or -1. */
  standIndexOf(a: number): number;
  /** Carts per train for the aircraft's stand size. */
  cartsFor(a: number): number;
  /** Vehicles of a kind the airport owns. */
  owned(kind: number): number;
  /** Catering trucks the catering units hold. */
  cateringTrucks(): number;
  /** `STAND_UPGRADE` bits of the stand the aircraft is parked on, 0 when none. */
  upgradesOf(a: number): number;
  /** Boarding mode of the aircraft's stand, see `BOARDING` in the turnaround engine. */
  boardingOf(a: number): number;
  /** Baggage trips, missing where the bags need no trains (tests of other systems). */
  trips?: BagTrips;
}

/**
 * Ground support equipment for turnarounds (T60). With a depot and a service road to the stand, crew
 * vehicles leave the depot one at a time, drive the precomputed lane of the stand's route, then their
 * stand path to the dock, and leave the same way. Without one they appear at the stand's road point, as
 * before roads existed. Junctions and taxiway crossings are held by one vehicle at a time, a crossing
 * also waits for aircraft on the crossed taxiway, and vehicles keep their gap to the one ahead.
 * Airline turnarounds wait for their docked vehicles (T63), so vehicles are part of saves and hashes.
 */
export class Gse {
  count = 0;
  readonly active = new Uint8Array(MAX_VEHICLES);
  readonly kind = new Uint8Array(MAX_VEHICLES);
  readonly state = new Uint8Array(MAX_VEHICLES);
  readonly owner = new Int32Array(MAX_VEHICLES).fill(-1);
  readonly x = new Float64Array(MAX_VEHICLES);
  readonly y = new Float64Array(MAX_VEHICLES);
  readonly heading = new Float64Array(MAX_VEHICLES);
  /** The vehicle a towed cart hangs behind, and the cart behind each vehicle, or -1. */
  readonly lead = new Int32Array(MAX_VEHICLES).fill(-1);
  readonly tail = new Int32Array(MAX_VEHICLES).fill(-1);
  /** World waypoints of each vehicle's stand path, and the waypoint it drives to. */
  private readonly wpX = new Float64Array(MAX_VEHICLES * MAX_WP);
  private readonly wpY = new Float64Array(MAX_VEHICLES * MAX_WP);
  private readonly wpN = new Uint8Array(MAX_VEHICLES);
  private readonly ti = new Uint8Array(MAX_VEHICLES);
  /** Leave path of a train tractor, forward and out, in world waypoints; zero length for every other vehicle. */
  private readonly outX = new Float64Array(MAX_VEHICLES * MAX_WP);
  private readonly outY = new Float64Array(MAX_VEHICLES * MAX_WP);
  private readonly outN = new Uint8Array(MAX_VEHICLES);
  /** Heading the vehicle takes once it reaches its dock. */
  private readonly dockHead = new Float64Array(MAX_VEHICLES);
  /** Local offset in the aircraft frame for attached vehicles. */
  private readonly lf = new Float64Array(MAX_VEHICLES);
  /** Road route: stand index, the next lane point, and the road net build the route belongs to. */
  private readonly rStand = new Int32Array(MAX_VEHICLES).fill(-1);
  private readonly ri = new Int32Array(MAX_VEHICLES);
  private readonly rVer = new Int32Array(MAX_VEHICLES);
  /** Up to two road nodes a vehicle holds, and how long it has waited for the next. */
  private readonly held = new Int32Array(MAX_VEHICLES * 2).fill(-1);
  private readonly waited = new Int32Array(MAX_VEHICLES);
  /** The vehicle ahead on the road, refreshed a few times a second, or -1. */
  private readonly ahead = new Int32Array(MAX_VEHICLES).fill(-1);
  /** 1 when the vehicle leaves as soon as it reaches the stand, because its aircraft left first. */
  private readonly turnBack = new Uint8Array(MAX_VEHICLES);
  /** Vehicles of each kind out of their depot, and catering trucks out of the catering units. */
  private readonly out = new Int32Array(KINDS);
  private outUnit = 0;
  /** 1 when the vehicle spawned from a catering unit rather than a depot. */
  private readonly fromUnit = new Uint8Array(MAX_VEHICLES);
  /** Flight the aircraft slot was serviced for, so a turnaround spawns its crew once. */
  private readonly served = new Int32Array(MAX_AIRCRAFT).fill(-1);
  /** 1 once an aircraft's crew was sent away ahead of the end of its turnaround. */
  private readonly cleared = new Uint8Array(MAX_AIRCRAFT);
  /** Turnaround timer when the crew was called, so a short turnaround keeps its crew for two thirds of it. */
  private readonly turnAt = new Int32Array(MAX_AIRCRAFT);
  /**
   * The vehicle on the leg between an aircraft's road point and its stand path, or -1. One at a time,
   * so crews from both sides never meet where the road ends.
   */
  private readonly front = new Int32Array(MAX_AIRCRAFT).fill(-1);
  private readonly tugged = new Int32Array(MAX_AIRCRAFT).fill(-1);
  /**
   * Crew sequencing per aircraft side, in DOCK_ORDER: a vehicle drives in only once
   * the one before it on its side is docked, and leaves only once the one after it has gone.
   * pending holds one bit per kind still to drive in, last the newest vehicle on each side, and prev
   * links each vehicle to the one that docked before it on its side. waiting marks a side whose next
   * vehicle waits for the depot exit to clear.
   */
  private readonly pending = new Uint32Array(MAX_AIRCRAFT);
  private readonly waiting = new Uint8Array(MAX_AIRCRAFT * 2);
  private readonly last = new Int32Array(MAX_AIRCRAFT * 2).fill(-1);
  private readonly prev = new Int32Array(MAX_VEHICLES).fill(-1);
  /** One bit per vehicle kind docked at each aircraft, read by the turnaround tasks (T63). */
  readonly dockedMask = new Uint32Array(MAX_AIRCRAFT);
  /** 1 when the vehicle counts against the owned fleet of its kind while it is out. */
  private readonly counted = new Uint8Array(MAX_VEHICLES);
  /** Baggage trip of a train (T78): TRIP_ARR, TRIP_DEP or 0, its leg, the flight serial, the bay index, slot and ticks left at the slot. */
  private readonly trip = new Uint8Array(MAX_VEHICLES);
  private readonly tripLeg = new Uint8Array(MAX_VEHICLES);
  private readonly tripSer = new Int32Array(MAX_VEHICLES);
  private readonly tripBay = new Int32Array(MAX_VEHICLES).fill(-1);
  private readonly slot = new Int32Array(MAX_VEHICLES).fill(-1);
  private readonly tripT = new Int32Array(MAX_VEHICLES);
  /** Flight each aircraft slot last sent a departure train for, so a turnaround sends one. */
  private readonly depSent = new Int32Array(MAX_AIRCRAFT).fill(-1);
  /** Serial whose arriving bags wait for the aircraft's crew train to dock, 0 for none. */
  private readonly arrPending = new Int32Array(MAX_AIRCRAFT);
  /** Turnaround task state: an airline flight's crew leaves once its vehicle tasks are done. Set by the sim. */
  turns: { readonly vehDone: Uint8Array; readonly flightOf: Int32Array } | null = null;
  private readonly pose: TowPose = { x: 0, y: 0, heading: 0 };
  private roadVersion = -1;
  private phase = 0;

  constructor(
    private readonly traffic: Traffic,
    private readonly host: GseHost | null = null,
  ) {
    prepareDockPaths();
  }

  reset(): void {
    this.active.fill(0);
    this.owner.fill(-1);
    this.served.fill(-1);
    this.tugged.fill(-1);
    this.cleared.fill(0);
    this.front.fill(-1);
    this.pending.fill(0);
    this.waiting.fill(0);
    this.last.fill(-1);
    this.prev.fill(-1);
    this.lead.fill(-1);
    this.tail.fill(-1);
    this.held.fill(-1);
    this.out.fill(0);
    this.outUnit = 0;
    this.fromUnit.fill(0);
    this.count = 0;
    this.dockedMask.fill(0);
    this.counted.fill(0);
    this.trip.fill(0);
    this.tripLeg.fill(0);
    this.tripSer.fill(0);
    this.tripBay.fill(-1);
    this.slot.fill(-1);
    this.tripT.fill(0);
    this.depSent.fill(-1);
    this.arrPending.fill(0);
  }

  /** True when the type's crew has a vehicle of the kind with a drive path to its dock. */
  crewHas(type: number, kind: number): boolean {
    return (crewMask[type] & (1 << kind)) !== 0 && pathN[type * KINDS + kind] >= 2;
  }

  /** `STAND_UPGRADE` bits of the aircraft's stand, 0 without a host. */
  upgradesOf(a: number): number {
    return this.host ? this.host.upgradesOf(a) : 0;
  }

  /** Boarding mode of the aircraft's stand, 0 without a host. */
  boardingOf(a: number): number {
    return this.host ? this.host.boardingOf(a) : 0;
  }

  /** Vehicles of a kind the airport owns, 0 without a host. */
  owned(kind: number): number {
    return this.host ? this.host.owned(kind) : 0;
  }

  /** Crew kinds of an aircraft at its stand: the dispenser replaces the refueller at a hydrant pit, fixed power drops the GPU. */
  private crewAt(a: number): number {
    const upgrades = this.upgradesOf(a);
    let crew = crewMask[this.traffic.type[a]];
    if ((upgrades & STAND_UPGRADE.hydrantPit) !== 0) crew &= ~(1 << REFUELLER);
    else crew &= ~(1 << DISPENSER);
    if ((upgrades & STAND_UPGRADE.fixedPower) !== 0) crew &= ~(1 << GPU);
    return crew;
  }

  /** True when no crew vehicle of the aircraft is left on its stand: every one is gone or on the road home. */
  crewGone(a: number): boolean {
    if (this.pending[a] !== 0) return false;
    for (let v = 0; v < MAX_VEHICLES; v++) {
      if (this.active[v] === 0 || this.owner[v] !== a || this.kind[v] === TUG) continue;
      const s = this.state[v];
      if (s !== RoadOut && s !== Towed) return false;
    }
    return true;
  }

  // hot
  update(): void {
    const t = this.traffic;
    if (this.host && this.host.roads.version !== this.roadVersion) this.onRoadsRebuilt();
    // Crews only change when an aircraft changes state, so look for that twice a second.
    if (this.phase++ % 5 === 0) {
      this.scan(t);
      if (this.count > 0) this.findAhead();
    }
    if (this.count === 0) return;
    this.move(t);
  }

  // Saving (T63: vehicles change turnaround timing, so they are saved and hashed) ----------

  private arrays(): Record<string, Float64Array | Int32Array | Uint32Array | Uint8Array> {
    return {
      active: this.active, kind: this.kind, state: this.state, owner: this.owner, x: this.x, y: this.y, heading: this.heading,
      lead: this.lead, tail: this.tail, wpX: this.wpX, wpY: this.wpY, wpN: this.wpN, ti: this.ti, outX: this.outX, outY: this.outY,
      outN: this.outN, dockHead: this.dockHead, lf: this.lf, rStand: this.rStand, ri: this.ri, held: this.held, waited: this.waited,
      ahead: this.ahead, turnBack: this.turnBack, out: this.out, served: this.served, cleared: this.cleared, turnAt: this.turnAt,
      front: this.front, tugged: this.tugged, pending: this.pending, waiting: this.waiting, last: this.last, prev: this.prev,
      dockedMask: this.dockedMask, counted: this.counted, fromUnit: this.fromUnit,
      trip: this.trip, tripLeg: this.tripLeg, tripSer: this.tripSer, tripBay: this.tripBay, slot: this.slot, tripT: this.tripT, depSent: this.depSent, arrPending: this.arrPending,
    };
  }

  saveState(): unknown {
    const arrays: Record<string, string> = {};
    const src = this.arrays();
    for (const k of Object.keys(src)) arrays[k] = packTyped(src[k]);
    // Road routes are valid for the road net they were made on; the restored net has its own version number.
    const routeOk = new Uint8Array(MAX_VEHICLES);
    for (let v = 0; v < MAX_VEHICLES; v++) routeOk[v] = this.active[v] === 1 && this.rVer[v] === this.roadVersion ? 1 : 0;
    arrays.routeOk = packTyped(routeOk);
    return { arrays, count: this.count, outUnit: this.outUnit, phase: this.phase, roadsCurrent: this.host !== null && this.roadVersion === this.host.roads.version };
  }

  /** Restores the vehicles after the road net was rebuilt for the loaded airfield. A save without vehicles starts empty. */
  loadState(raw: unknown): void {
    this.reset();
    const o = raw as { arrays?: Record<string, string>; count?: number; outUnit?: number; phase?: number; roadsCurrent?: boolean } | undefined;
    const roads = this.host?.roads;
    this.roadVersion = roads ? roads.version : -1;
    if (!o?.arrays) return;
    const dst = this.arrays();
    for (const k of Object.keys(dst)) {
      const a = dst[k];
      if (o.arrays[k] !== undefined) unpackInto(o.arrays[k], a as never, a.constructor as never);
    }
    const routeOk = o.arrays.routeOk !== undefined ? unpackTyped(o.arrays.routeOk, Uint8Array) : new Uint8Array(MAX_VEHICLES);
    // A save made before the vehicles saw a road rebuild replays that rebuild on the first update, with every route stale.
    const stale = o.roadsCurrent === false;
    for (let v = 0; v < MAX_VEHICLES; v++) this.rVer[v] = routeOk[v] === 1 && !stale ? this.roadVersion : -1;
    if (stale) this.roadVersion = -1;
    this.count = o.count ?? 0;
    this.outUnit = o.outUnit ?? 0;
    this.phase = o.phase ?? 0;
    if (roads) {
      for (let i = 0; i < this.held.length; i++) {
        const n = this.held[i];
        if (n >= 0 && n < roads.nodeOwner.length) roads.nodeOwner[n] = i >> 1;
      }
    }
  }

  hash(h: number): number {
    let acc = foldU32(h, this.count);
    acc = foldInts(acc, this.state, MAX_VEHICLES);
    acc = foldInts(acc, this.owner, MAX_VEHICLES);
    acc = foldInts(acc, this.kind, MAX_VEHICLES);
    for (let i = 0; i < MAX_AIRCRAFT; i++) acc = foldU32(acc, this.dockedMask[i]);
    for (let v = 0; v < MAX_VEHICLES; v++) if (this.active[v] === 1) acc = foldU32(acc, Math.floor(this.x[v] * 100) ^ (Math.floor(this.y[v] * 100) << 7));
    return acc;
  }

  /** True when a vehicle is at its dock: docked itself, or a cart in a train whose tractor is docked. */
  isDocked(v: number): boolean {
    return this.state[this.trainHead(v)] === Work;
  }

  /** True when vehicle b belongs to the same train as a. */
  sameTrain(a: number, b: number): boolean {
    return this.trainHead(a) === this.trainHead(b);
  }

  private trainHead(v: number): number {
    let h = v;
    while (this.lead[h] >= 0) h = this.lead[h];
    return h;
  }

  /** Routes of an older road net are gone: vehicles on the way in jump to their stand, those on the way out go home. */
  private onRoadsRebuilt(): void {
    const roads = this.host!.roads;
    this.roadVersion = roads.version;
    this.held.fill(-1);
    for (let v = 0; v < MAX_VEHICLES; v++) {
      if (this.active[v] === 0) continue;
      // A train on a baggage trip has no route on the new net; its bags settle and it goes (T78).
      if (this.trip[v] !== 0 && this.lead[v] < 0 && this.tripLeg[v] !== LEG_STAND) {
        this.abortTrip(v);
        continue;
      }
      if (this.state[v] === RoadIn) {
        this.rStand[v] = -1;
        this.rVer[v] = -1;
        if (this.turnBack[v] === 1) {
          this.turnBack[v] = 0;
          this.outN[v] = 0;
          this.free(v);
          continue;
        }
        if (!this.reachStand(v)) {
          this.dropHeld(v);
          if (this.wpN[v] < 2) {
            this.free(v);
            continue;
          }
          const k = v * MAX_WP;
          this.x[v] = this.wpX[k];
          this.y[v] = this.wpY[k];
          this.heading[v] = atan2Det(this.wpY[k + 1] - this.y[v], this.wpX[k + 1] - this.x[v]);
          this.ti[v] = 1;
          this.state[v] = Drive;
        }
      } else if (this.state[v] === RoadOut) this.free(v);
    }
  }

  private scan(t: Traffic): void {
    for (let a = 0; a < MAX_AIRCRAFT; a++) {
      const st = t.state[a];
      const f = t.flight[a];
      if (st === AcState.Turnaround && f >= 0 && this.served[a] !== f) {
        this.served[a] = f;
        this.cleared[a] = 0;
        this.turnAt[a] = t.timer[a];
        this.spawnCrew(a);
      } else if (st !== AcState.Turnaround && this.served[a] !== -1) {
        this.served[a] = -1;
        this.depSent[a] = -1;
        if (this.cleared[a] === 0) this.release(a, false);
        this.cleared[a] = 0;
      } else if (st === AcState.Turnaround && this.cleared[a] === 0 && this.crewDone(a)) {
        this.cleared[a] = 1;
        this.release(a, false);
      }
      if (st !== AcState.Turnaround && this.depSent[a] !== -1) this.depSent[a] = -1;
      if (this.served[a] !== -1) {
        for (let side = SIDE_R; side <= SIDE_L; side++) if (this.waiting[a * 2 + side] === 1) this.advance(a, side);
        if (st === AcState.Turnaround && f >= 0 && this.depSent[a] !== f && t.tasked[a] === 1 && this.host?.trips && this.cleared[a] === 0 && this.sendDeparture(a)) this.depSent[a] = f;
      }
      if (st === AcState.Pushback && f >= 0 && this.tugged[a] !== f) {
        this.tugged[a] = f;
        this.spawnTug(a);
      } else if (st !== AcState.Pushback && this.tugged[a] !== -1) {
        this.tugged[a] = -1;
        this.release(a, true);
      }
    }
  }

  /**
   * True when the crew of an aircraft may leave. A tasked airline flight lets it go once its vehicle tasks are done
   * (T63); other traffic starts to leave before the timer ends, so the stand is clear by pushback.
   */
  private crewDone(a: number): boolean {
    const t = this.traffic;
    // The task list must be the current flight's: until the turnaround starts it, vehDone still holds the last flight's
    // value, and reading that would send the new crew home before it arrives, so the turnaround waited forever.
    if (t.tasked[a] === 1) return this.turns !== null && this.turns.flightOf[a] === t.flight[a] && this.turns.vehDone[a] === 1;
    return t.timer[a] <= Math.min(CLEAR_LEAD_TICKS, this.turnAt[a] / 3);
  }

  /** For every vehicle on a road, the nearest one ahead in its lane. Quadratic, but only a few times a second. */
  private findAhead(): void {
    for (let v = 0; v < MAX_VEHICLES; v++) {
      this.ahead[v] = -1;
      if (this.active[v] === 0 || (this.state[v] !== RoadIn && this.state[v] !== RoadOut)) continue;
      const hx = cosLut(this.heading[v]);
      const hy = sinLut(this.heading[v]);
      let best = FOLLOW_LOOK_M;
      for (let o = 0; o < MAX_VEHICLES; o++) {
        if (o === v || this.active[o] === 0 || this.lead[o] === v) continue;
        const dx = this.x[o] - this.x[v];
        const dy = this.y[o] - this.y[v];
        const along = dx * hx + dy * hy;
        if (along <= 0 || along >= best) continue;
        const across = dx * hy - dy * hx;
        if (across > 1.5 || across < -1.5) continue;
        // Only a vehicle going the same way is followed; oncoming ones keep to their own lane.
        if (cosLut(this.heading[o]) * hx + sinLut(this.heading[o]) * hy < 0.5) continue;
        best = along;
        this.ahead[v] = o;
      }
    }
  }

  private move(t: Traffic): void {
    for (let v = 0; v < MAX_VEHICLES; v++) {
      if (this.active[v] === 0) continue;
      const s = this.state[v];
      if (s === Attached) {
        const a = this.owner[v];
        const h = t.heading[a];
        this.x[v] = t.x[a] + cosLut(h) * this.lf[v];
        this.y[v] = t.y[a] + sinLut(h) * this.lf[v];
        this.heading[v] = h;
      } else if (s === RoadIn || s === RoadOut) {
        this.stepRoad(v);
      } else if (s === Drive || s === Leave) {
        this.step(v);
      } else if (s === BayWait) {
        this.takeSlot(v);
      } else if (s === BayIn) {
        if (this.stepPath(v, this.wpX, this.wpY, this.wpN[v], APRON_STEP_M)) {
          this.ti[v] = 0;
          this.state[v] = BayRev;
        }
      } else if (s === BayRev) {
        if (this.stepReverse(v)) this.startSlotWork(v);
      } else if (s === BayWork) {
        this.stepSlotWork(v);
      } else if (s === BayOut) {
        if (this.stepPath(v, this.wpX, this.wpY, this.wpN[v], APRON_STEP_M)) this.leaveBay(v);
      }
    }
    // Carts follow their lead after every lead has moved; a reversing train moves its carts itself.
    for (let v = 0; v < MAX_VEHICLES; v++) {
      if (this.active[v] === 0 || this.lead[v] >= 0 || this.tail[v] < 0 || this.state[v] === BayRev) continue;
      let lead = v;
      for (let c = this.tail[v]; c >= 0; c = this.tail[c]) {
        const g = GSE[this.kind[lead]];
        const hx = this.x[lead] - cosLut(this.heading[lead]) * (g.lengthM / 2);
        const hy = this.y[lead] - sinLut(this.heading[lead]) * (g.lengthM / 2);
        this.pose.heading = this.heading[c];
        followHitch(hx, hy, this.x[c], this.y[c], CART_ARM, this.pose);
        this.x[c] = this.pose.x;
        this.y[c] = this.pose.y;
        this.heading[c] = this.pose.heading;
        lead = c;
      }
    }
  }

  /** True when the vehicle ahead is too close to move on. */
  private blocked(v: number): boolean {
    const o = this.ahead[v];
    if (o < 0 || this.active[o] === 0) return false;
    const dx = this.x[o] - this.x[v];
    const dy = this.y[o] - this.y[v];
    const need = (GSE[this.kind[v]].lengthM + GSE[this.kind[o]].lengthM) / 2 + GROUND.vehicleGapM;
    return dx * dx + dy * dy < need * need;
  }

  /**
   * One tick along the road lane. Before a junction or crossing node the vehicle must hold it; a crossing
   * is only taken while no aircraft is on or about to enter the crossed taxiway section.
   */
  private stepRoad(v: number): void {
    const roads = this.host!.roads;
    if (this.blocked(v)) return;
    const k = this.ri[v];
    const node = roads.ptNode[k];
    const dx = roads.ptX[k] - this.x[v];
    const dy = roads.ptY[k] - this.y[v];
    const d = Math.sqrt(dx * dx + dy * dy);
    const holdM = roads.nodeHoldM[node];
    // The vehicle's front stops at the hold distance, so it never noses past a hold line.
    if (holdM > 0 && d - GSE[this.kind[v]].lengthM / 2 <= holdM && !this.holds(v, node)) {
      if (!this.tryHold(v, node)) {
        if (++this.waited[v] < NODE_PATIENCE) return;
      }
      this.waited[v] = 0;
    }
    this.releasePassed(v);
    const s0 = this.rStand[v];
    // Home: a returning vehicle drives into the depot once its front reaches the door.
    const toBay = this.trip[v] !== 0 && this.tripLeg[v] === LEG_TO_BAY;
    if (this.state[v] === RoadOut && !toBay && k === roads.outStart[s0] + roads.outLen[s0] - 1 && d <= GSE[this.kind[v]].lengthM / 2) {
      this.free(v);
      return;
    }
    const step = Math.max(roads.ptStep[k > 0 ? k - 1 : k], SLOW_STEP_M);
    if (d <= step) {
      this.x[v] = roads.ptX[k];
      this.y[v] = roads.ptY[k];
      const s = this.rStand[v];
      const end = this.state[v] === RoadIn ? roads.inStart[s] + roads.inLen[s] : roads.outStart[s] + roads.outLen[s];
      if (k + 1 < end) {
        this.ri[v] = k + 1;
        return;
      }
      if (toBay) this.takeSlot(v);
      else if (this.state[v] === RoadIn && this.trip[v] === TRIP_DEP) this.trainAtStand(v);
      else if (this.state[v] === RoadIn) this.reachStand(v);
      else this.free(v);
      return;
    }
    // On the way out, the leg is free once the vehicle is past the first lane point; then the one before it may go.
    if (this.state[v] === RoadOut && k > roads.outStart[this.rStand[v]] + 1 && this.owner[v] >= 0 && this.front[this.owner[v]] === v) {
      this.leaveFront(v);
      this.sendPrev(v);
    }
    if (this.trip[v] === TRIP_ARR && this.owner[v] >= 0 && this.state[v] === RoadOut && k > roads.outStart[this.rStand[v]] + 1) {
      this.leaveFront(v);
      this.disown(v);
    }
    this.heading[v] = atan2Det(dy, dx);
    this.x[v] += (dx / d) * step;
    this.y[v] += (dy / d) * step;
  }

  private holds(v: number, node: number): boolean {
    return this.held[v * 2] === node || this.held[v * 2 + 1] === node;
  }

  private tryHold(v: number, node: number): boolean {
    const roads = this.host!.roads;
    const owner = roads.nodeOwner[node];
    if (owner >= 0 && owner !== v) return false;
    const slot = roads.nodeCrossSlot[node];
    if (slot >= 0 && this.traffic.taxiOnEdges(roads.crossMark[slot])) return false;
    roads.nodeOwner[node] = v;
    const i = this.held[v * 2] < 0 ? v * 2 : v * 2 + 1;
    if (this.held[i] >= 0) roads.nodeOwner[this.held[i]] = -1;
    this.held[i] = node;
    return true;
  }

  /** Lets go of held nodes the vehicle and its carts are clear of. */
  private releasePassed(v: number): void {
    const roads = this.host!.roads;
    let trainM = GSE[this.kind[v]].lengthM / 2;
    for (let c = this.tail[v]; c >= 0; c = this.tail[c]) trainM += GSE[CART].lengthM + GROUND.train.hitchGapM;
    for (let i = v * 2; i <= v * 2 + 1; i++) {
      const n = this.held[i];
      if (n < 0 || roads.ptNode[this.ri[v]] === n) continue;
      const dx = roads.graph.nodeX[n] - this.x[v];
      const dy = roads.graph.nodeY[n] - this.y[v];
      const clear = roads.nodeHoldM[n] + trainM;
      if (dx * dx + dy * dy > clear * clear) {
        roads.nodeOwner[n] = -1;
        this.held[i] = -1;
      }
    }
  }

  private dropHeld(v: number): void {
    if (!this.host) return;
    for (let i = v * 2; i <= v * 2 + 1; i++) {
      const n = this.held[i];
      if (n >= 0 && this.host.roads.nodeOwner[n] === v) this.host.roads.nodeOwner[n] = -1;
      this.held[i] = -1;
    }
  }

  /**
   * A vehicle at its stand's road point starts its stand path once the leg to it is free, or turns straight
   * back when its aircraft has left. Returns false while it waits.
   */
  private reachStand(v: number): boolean {
    const a = this.owner[v];
    if (this.turnBack[v] === 0 && this.front[a] >= 0 && this.front[a] !== v) return false;
    this.dropHeld(v);
    if (this.turnBack[v] === 1) {
      this.turnBack[v] = 0;
      this.outN[v] = 0;
      this.ti[v] = 0;
      this.state[v] = Leave;
      this.endLeave(v);
      return true;
    }
    // Along the strip from the connection point to the stand path's first point, then on to the dock.
    this.front[a] = v;
    this.ti[v] = 0;
    this.state[v] = Drive;
    return true;
  }

  /** Takes the leg between the stand and its road point for a vehicle that goes home by road. False while another holds it. */
  private takeFront(v: number): boolean {
    const a = this.owner[v];
    if (this.rStand[v] < 0 || a < 0) return true;
    if (this.front[a] >= 0 && this.front[a] !== v) return false;
    this.front[a] = v;
    return true;
  }

  /** Frees the leg between the stand and its road point when this vehicle holds it. */
  private leaveFront(v: number): void {
    const a = this.owner[v];
    if (a >= 0 && this.front[a] === v) this.front[a] = -1;
  }

  private step(v: number): void {
    const leaving = this.state[v] === Leave;
    const useOut = leaving && this.outN[v] > 0;
    const k = v * MAX_WP + this.ti[v];
    const tx = useOut ? this.outX[k] : this.wpX[k];
    const ty = useOut ? this.outY[k] : this.wpY[k];
    const dx = tx - this.x[v];
    const dy = ty - this.y[v];
    const d = Math.sqrt(dx * dx + dy * dy);
    // The last meters to the dock are driven slowly.
    const toDock = !leaving && this.ti[v] === this.wpN[v] - 1 && d <= GROUND.approach.slowLastM;
    const stepM = toDock ? SLOW_STEP_M : APRON_STEP_M;
    if (d <= stepM) {
      this.x[v] = tx;
      this.y[v] = ty;
      if (leaving) {
        // At the waiting point the vehicle takes the leg to the road before it drives onto the road line.
        if (useOut) {
          if (this.ti[v] === this.outN[v] - 1) this.endLeave(v);
          else if (this.ti[v] !== this.outN[v] - 2 || this.takeFront(v)) this.ti[v]++;
        } else if (this.ti[v] === 0) this.endLeave(v);
        else if (this.ti[v] !== 1 || this.takeFront(v)) this.ti[v]--;
      } else if (this.ti[v] <= 1) {
        // On the leg from the road line to the waiting point; the leg is free once the vehicle is in the box.
        if (this.ti[v] === 1) this.leaveFront(v);
        this.ti[v]++;
      } else if (this.ti[v] === this.wpN[v] - 1) {
        this.state[v] = Work;
        this.dockedMask[this.owner[v]] |= 1 << this.kind[v];
        this.heading[v] = this.dockHead[v];
        if (this.trip[v] === TRIP_DEP) this.joinCrew(v);
        const a = this.owner[v];
        this.advance(a, sideOf[this.kind[v]]);
        if (this.kind[v] === TRACTOR && this.trip[v] === 0 && this.arrPending[a] > 0) {
          const serial = this.arrPending[a];
          this.arrPending[a] = 0;
          // A road edit since the unload may have cut the trip: the bags then settle in the bay, as an aborted trip's do.
          if (this.host!.roads.tripOk(this.host!.standIndexOf(a))) this.startArrival(v, a, serial);
          else this.host!.trips!.dropOff(serial, true);
        }
      } else {
        this.ti[v]++;
      }
      return;
    }
    this.heading[v] = atan2Det(dy, dx);
    this.x[v] += (dx / d) * stepM;
    this.y[v] += (dy / d) * stepM;
  }

  /** A leaving vehicle back at its stand's road point: home along the road when there is one, else gone. Sends the one that docked before it away. */
  private endLeave(v: number): void {
    const s = this.rStand[v];
    const roads = this.host?.roads;
    if (roads && s >= 0 && this.rVer[v] === roads.version && s < roads.standRoad.length && roads.standRoad[s] === 1) {
      const a = this.owner[v];
      // Wait at the end of the stand path until the leg to the road is free.
      if (this.front[a] >= 0 && this.front[a] !== v) return;
      this.front[a] = v;
      this.state[v] = RoadOut;
      this.ri[v] = roads.outStart[s];
      return;
    }
    this.sendPrev(v);
    this.free(v);
  }

  /** Sends away the crew member that docked before this one on its side. */
  private sendPrev(v: number): void {
    const before = this.prev[v];
    this.prev[v] = -1;
    if (before >= 0) this.leave(before);
  }

  /** Frees a vehicle and the carts it tows. */
  private free(v: number): void {
    this.dropHeld(v);
    this.leaveFront(v);
    this.sendPrev(v);
    for (let c = v; c >= 0; ) {
      const next = this.tail[c];
      const unit = this.fromUnit[c] === 1;
      if (this.state[c] === Work && this.owner[c] >= 0) this.dockedMask[this.owner[c]] &= ~(1 << this.kind[c]);
      if (unit && this.outUnit > 0) this.outUnit--;
      else if (this.counted[c] === 1 && this.out[this.kind[c]] > 0) this.out[this.kind[c]]--;
      this.counted[c] = 0;
      this.fromUnit[c] = 0;
      this.active[c] = 0;
      this.owner[c] = -1;
      this.lead[c] = -1;
      this.tail[c] = -1;
      this.rStand[c] = -1;
      this.outN[c] = 0;
      this.turnBack[c] = 0;
      this.trip[c] = 0;
      this.slot[c] = -1;
      this.count--;
      c = next;
    }
  }

  /** Turns a vehicle back along its drive. A vehicle still on the road in turns back once it reaches the stand. */
  private leave(v: number): void {
    const s = this.state[v];
    if (s === Leave || s === RoadOut) return;
    if (s === Work) this.dockedMask[this.owner[v]] &= ~(1 << this.kind[v]);
    if (s === RoadIn) {
      this.turnBack[v] = 1;
      return;
    }
    if (this.outN[v] > 0 && s === Work) {
      // A train drives forward and out, never back through its carts.
      this.ti[v] = 1;
      this.state[v] = Leave;
      return;
    }
    this.outN[v] = 0;
    if (s === Work) this.ti[v] = this.wpN[v] - 2;
    else if (s === Drive) this.ti[v] = Math.max(0, this.ti[v] - 1);
    else this.ti[v] = 0;
    this.state[v] = Leave;
  }

  /**
   * Sends the vehicles of an aircraft away. Tugs are released separately from the turnaround crew.
   * Crew vehicles still to come are dropped, and on each side the newest leaves first.
   */
  private release(a: number, tugs: boolean): void {
    if (!tugs) {
      this.pending[a] = 0;
      for (let side = SIDE_R; side <= SIDE_L; side++) {
        this.waiting[a * 2 + side] = 0;
        const v = this.last[a * 2 + side];
        this.last[a * 2 + side] = -1;
        if (v >= 0) this.leave(v);
      }
      return;
    }
    for (let v = 0; v < MAX_VEHICLES; v++) {
      if (this.active[v] === 1 && this.owner[v] === a && this.kind[v] === TUG) this.free(v);
    }
  }

  /** Sends in the next pending crew vehicle on one side of an aircraft, in DOCK_ORDER. */
  private advance(a: number, side: number): void {
    this.waiting[a * 2 + side] = 0;
    for (let i = 0; i < DOCK_ORDER.length; i++) {
      const k = DOCK_ORDER[i];
      const bit = 1 << k;
      if ((this.pending[a] & bit) === 0 || sideOf[k] !== side) continue;
      const v = this.spawnDock(a, k);
      // The depot exit is busy, or an airline flight waits for a vehicle of the kind to be free (T63): try again on the next scan.
      if (v === -2 || (v === -3 && this.traffic.tasked[a] === 1)) {
        this.waiting[a * 2 + side] = 1;
        return;
      }
      this.pending[a] &= ~bit;
      if (v < 0) continue;
      this.prev[v] = this.last[a * 2 + side];
      this.last[a * 2 + side] = v;
      return;
    }
  }

  private alloc(): number {
    for (let v = 0; v < MAX_VEHICLES; v++) {
      if (this.active[v] === 0) {
        this.active[v] = 1;
        this.count++;
        this.lead[v] = -1;
        this.tail[v] = -1;
        this.rStand[v] = -1;
        this.outN[v] = 0;
        this.turnBack[v] = 0;
        this.counted[v] = 0;
        this.fromUnit[v] = 0;
        this.ahead[v] = -1;
        this.waited[v] = 0;
        this.trip[v] = 0;
        this.tripLeg[v] = 0;
        this.tripBay[v] = -1;
        this.slot[v] = -1;
        return v;
      }
    }
    return -1;
  }

  /** True when no vehicle stands within the clear radius of a point. */
  private clearAt(x: number, y: number): boolean {
    for (let v = 0; v < MAX_VEHICLES; v++) {
      if (this.active[v] === 0) continue;
      const dx = this.x[v] - x;
      const dy = this.y[v] - y;
      if (dx * dx + dy * dy < EXIT_CLEAR_M * EXIT_CLEAR_M) return false;
    }
    return true;
  }

  /**
   * One crew vehicle for an aircraft. With a road from a depot it leaves the depot when the exit is clear
   * and one of its kind is free (-2 while the exit is busy, -1 when none is free); without a road it
   * appears at the stand's road point. A tractor brings its train of carts. Returns the vehicle.
   */
  private spawnDock(a: number, kind: number): number {
    const t = this.traffic;
    const type = t.type[a];
    const pk = type * KINDS + kind;
    const n = pathN[pk];
    if (n < 2) return -1;
    const host = this.host;
    const roads = host?.roads;
    const s = host ? host.standIndexOf(a) : -1;
    // A catering truck comes from a catering unit that reaches the stand and has a truck free, else from a depot (T65).
    const nS = roads ? roads.standCount : 0;
    const fromUnit = !!roads && kind === CATERING && s >= 0 && s < nS && roads.standRoad[nS + s] === 1 && this.outUnit < host!.cateringTrucks();
    const r = fromUnit ? nS + s : s;
    const routed = !!roads && s >= 0 && s < nS && roads.standRoad[r] === 1;
    const carts = kind === TRACTOR && host ? host.cartsFor(a) : 0;
    // A vehicle from a depot, and every vehicle of an airline flight (T63, user: always wait), comes out of the owned fleet.
    const counted = !fromUnit && !!host && (routed || t.tasked[a] === 1);
    if (counted && this.out[kind] >= host!.owned(kind)) return -3;
    if (routed && !this.clearAt(roads!.ptX[roads!.inStart[r]], roads!.ptY[roads!.inStart[r]])) return -2;
    const v = this.alloc();
    if (v < 0) return -1;
    this.dockPathFor(v, a, kind, s);
    this.kind[v] = kind;
    this.owner[v] = a;
    this.prev[v] = -1;
    if (counted) {
      this.out[kind]++;
      this.counted[v] = 1;
    }
    if (routed) {
      this.rStand[v] = r;
      this.rVer[v] = roads!.version;
      if (fromUnit) {
        this.outUnit++;
        this.fromUnit[v] = 1;
      }
      // The vehicle, and its train, start just outside the depot door, so no part of them is in the building.
      const trainM = GSE[kind].lengthM + carts * (GSE[CART].lengthM + GROUND.train.hitchGapM);
      this.placeAlong(v, roads!, roads!.inStart[r], roads!.inStart[r] + roads!.inLen[r], trainM);
      this.state[v] = RoadIn;
    } else {
      this.ti[v] = 1;
      this.x[v] = this.wpX[v * MAX_WP];
      this.y[v] = this.wpY[v * MAX_WP];
      this.heading[v] = atan2Det(this.wpY[v * MAX_WP + 1] - this.y[v], this.wpX[v * MAX_WP + 1] - this.x[v]);
      this.state[v] = Drive;
    }
    if (carts > 0) this.hitchCarts(v, counted ? Math.min(carts, host!.owned(CART) - this.out[CART]) : carts, counted);
    return v;
  }

  /**
   * Fills a vehicle's stand path for aircraft a on stand index s: from the stand's road line to its waiting point and
   * on to the dock, with a train's forward leave path, and the heading it takes at the dock.
   */
  private dockPathFor(v: number, a: number, kind: number, s: number): void {
    const t = this.traffic;
    const type = t.type[a];
    const pk = type * KINDS + kind;
    const n = pathN[pk];
    const h = t.heading[a];
    const c = cosLut(h);
    const sn = sinLut(h);
    const half = AIRCRAFT[type].dimensions.lengthM / 2;
    const noseX = t.x[a] + c * half;
    const noseY = t.y[a] + sn * half;
    const toWorld = (lx: number, ly: number, out: Float64Array, outY: Float64Array, i: number): void => {
      out[v * MAX_WP + i] = noseX + lx * sn - ly * c;
      outY[v * MAX_WP + i] = noseY - lx * c - ly * sn;
    };
    // The stand path starts at the stand's road point, level with the staging point: ahead of the nose, outside the span.
    // Long vehicles wait deeper inside the box, so no part of them pokes onto the road.
    // The stand path starts on the road line level with the staging point, so the vehicle never cuts across in front
    // of the nose, then turns into the box to its waiting point, deeper for long vehicles, and on to the dock.
    this.roadLines(a, s, noseX, noseY, c, sn, this.lines);
    const roadLy = this.lines[0];
    const waitLy = this.lines[1] + GSE[kind].lengthM / 2;
    toWorld(pathX[pk * MAX_WP], roadLy, this.wpX, this.wpY, 0);
    toWorld(pathX[pk * MAX_WP], waitLy, this.wpX, this.wpY, 1);
    for (let i = 0; i < n; i++) toWorld(pathX[pk * MAX_WP + i], pathY[pk * MAX_WP + i], this.wpX, this.wpY, i + 2);
    this.wpN[v] = n + 2;
    if (kind === TRACTOR) {
      const m = trainOutN[type];
      toWorld(trainOutX[type * MAX_WP + m - 1], waitLy, this.outX, this.outY, m);
      toWorld(trainOutX[type * MAX_WP + m - 1], roadLy, this.outX, this.outY, m + 1);
      for (let i = 0; i < m; i++) toWorld(trainOutX[type * MAX_WP + i], trainOutY[type * MAX_WP + i], this.outX, this.outY, i);
      this.outN[v] = m + 2;
    }
    this.dockHead[v] = h + dockRel[pk];
  }

  // Baggage trains between bay slots and stands (T78) -------------------------------------------

  /**
   * The unload task of aircraft a is done: its docked train leaves the stand and takes the arriving bags of the flight
   * with this serial to the stand's bay. False when no train can make the trip, and the bags are then lost.
   */
  sendArrival(a: number, serial: number): boolean {
    const host = this.host;
    if (!host?.trips || this.traffic.tasked[a] !== 1 || (this.crewAt(a) & (1 << TRACTOR)) === 0) return false;
    if (!host.roads.tripOk(host.standIndexOf(a))) return false;
    let v = -1;
    for (let i = 0; i < MAX_VEHICLES && v < 0; i++) if (this.active[i] === 1 && this.owner[i] === a && this.kind[i] === TRACTOR && this.state[i] === Work && this.trip[i] === 0) v = i;
    // The unload runs on the belt loader, so the crew train may still be on its way: it takes the bags once it docks.
    if (v < 0) this.arrPending[a] = serial;
    else this.startArrival(v, a, serial);
    return true;
  }

  /** A docked crew train leaves the stand with the arriving bags of the serial, to the stand's bay. */
  private startArrival(v: number, a: number, serial: number): void {
    const host = this.host!;
    const roads = host.roads;
    const s = host.standIndexOf(a);
    this.unchain(a, v);
    this.trip[v] = TRIP_ARR;
    this.tripLeg[v] = LEG_TO_BAY;
    this.tripSer[v] = serial;
    this.tripBay[v] = roads.standBay[s];
    this.slot[v] = -1;
    // Its way out of the stand now ends on the route to the bay, driven from the stand to the bay.
    this.rStand[v] = roads.bayRoute(s);
    this.rVer[v] = roads.version;
    this.leave(v);
  }

  /** A docked departure train becomes the newest crew member on its side, and leaves with the crew. */
  private joinCrew(v: number): void {
    const side = this.owner[v] * 2 + sideOf[this.kind[v]];
    this.prev[v] = this.last[side];
    this.last[side] = v;
    this.trip[v] = 0;
    this.tripLeg[v] = 0;
  }

  /** Takes a vehicle out of its side's crew order, so the ones docked after it no longer wait for it. */
  private unchain(a: number, v: number): void {
    const side = a * 2 + sideOf[this.kind[v]];
    for (let o = 0; o < MAX_VEHICLES; o++) if (this.active[o] === 1 && this.prev[o] === v) this.prev[o] = this.prev[v];
    if (this.last[side] === v) this.last[side] = this.prev[v];
    this.prev[v] = -1;
  }

  /**
   * Sends a departure train from a depot to the bay of aircraft a once its arrival train has left and its bags are ready.
   * Returns false while it waits for a train or the depot exit.
   */
  private sendDeparture(a: number): boolean {
    const host = this.host!;
    const trips = host.trips!;
    const roads = host.roads;
    const s = host.standIndexOf(a);
    const docked = (this.dockedMask[a] & (1 << TRACTOR)) !== 0;
    if (!roads.tripOk(s)) {
      // No trip any more, so the load task needs a crew train again once the arrival train has gone; the bags are lost.
      if (docked) return true;
      if (!trips.unloadDone(a) || this.hasTrain(a)) return false;
      this.pending[a] |= 1 << TRACTOR;
      this.advance(a, sideOf[TRACTOR]);
      return true;
    }
    // The arrival train must have taken its bags and left the stand first, so two trains never share the dock.
    if (docked || !trips.unloadDone(a) || this.arrPending[a] > 0 || this.hasTrain(a) || !trips.ready(a)) return false;
    const b = roads.standBay[s];
    const r = roads.depotBayRoute(b);
    if (this.out[TRACTOR] >= host.owned(TRACTOR)) return false;
    if (!this.clearAt(roads.ptX[roads.inStart[r]], roads.ptY[roads.inStart[r]])) return false;
    const v = this.alloc();
    if (v < 0) return false;
    const carts = host.cartsFor(a);
    this.kind[v] = TRACTOR;
    this.owner[v] = a;
    this.prev[v] = -1;
    this.out[TRACTOR]++;
    this.counted[v] = 1;
    this.trip[v] = TRIP_DEP;
    this.tripLeg[v] = LEG_TO_BAY;
    this.tripSer[v] = trips.serialOf(a);
    this.tripBay[v] = b;
    this.slot[v] = -1;
    this.rStand[v] = r;
    this.rVer[v] = roads.version;
    const trainM = GSE[TRACTOR].lengthM + carts * (GSE[CART].lengthM + GROUND.train.hitchGapM);
    this.placeAlong(v, roads, roads.inStart[r], roads.inStart[r] + roads.inLen[r], trainM);
    this.state[v] = RoadIn;
    if (carts > 0) this.hitchCarts(v, Math.min(carts, host.owned(CART) - this.out[CART]), true);
    return true;
  }

  /** True while a crew train of the aircraft, one on no baggage trip, is out: driving in, docked or leaving its stand. */
  private hasTrain(a: number): boolean {
    for (let v = 0; v < MAX_VEHICLES; v++) if (this.active[v] === 1 && this.owner[v] === a && this.kind[v] === TRACTOR && this.trip[v] === 0) return true;
    return false;
  }

  /** Meters from a tractor's center to the center of its last cart. */
  private trainReach(v: number): number {
    let m = 0;
    let lead = v;
    for (let c = this.tail[v]; c >= 0; c = this.tail[c]) {
      m += GSE[this.kind[lead]].lengthM / 2 + GROUND.train.hitchGapM + GSE[CART].lengthM / 2;
      lead = c;
    }
    return m;
  }

  private lastOf(v: number): number {
    let c = v;
    while (this.tail[c] >= 0) c = this.tail[c];
    return c;
  }

  /**
   * A train at its bay's road connection point takes the lowest free slot: it turns along the bay face toward the slot,
   * drives on until its carts are straight, then reverses into the slot so its last cart stands on the truck edge
   * (docs/BAGGAGE.md 4.7). With every slot taken it waits.
   */
  private takeSlot(v: number): void {
    const trips = this.host!.trips!;
    // On a short route the train may reach its bay before it let go of its aircraft.
    if (this.trip[v] === TRIP_ARR && this.owner[v] >= 0) {
      this.leaveFront(v);
      this.disown(v);
    }
    const f = trips.frame(this.tripBay[v]);
    if (!f) {
      this.abortTrip(v);
      return;
    }
    let k = -1;
    for (let q = 0; q < f.slots && k < 0; q++) {
      let used = false;
      for (let o = 0; o < MAX_VEHICLES && !used; o++) if (o !== v && this.active[o] === 1 && this.trip[o] !== 0 && this.tripBay[o] === this.tripBay[v] && this.slot[o] === q) used = true;
      if (!used) k = q;
    }
    if (k < 0) {
      this.state[v] = BayWait;
      return;
    }
    this.dropHeld(v);
    this.slot[v] = k;
    this.tripLeg[v] = LEG_AT_BAY;
    const lane = BAGGAGE.bay.stagingLaneM;
    const R = BAGGAGE.bay.turnRadiusM;
    const uc = f.widthM / 2;
    const uk = BAGGAGE.bay.slotWidthM * (k + 0.5);
    const sg = uk >= uc ? 1 : -1;
    const reach = this.trainReach(v);
    const set = (xs: Float64Array, ys: Float64Array, i: number, u: number, w: number): void => {
      const p = bayPoint(f, u, w);
      xs[v * MAX_WP + i] = p.x;
      ys[v * MAX_WP + i] = p.y;
    };
    // Forward: a quarter turn from the connection point onto the line along the bay face, then straight past the slot.
    set(this.wpX, this.wpY, 0, uc + sg * R * (1 - C30), lane + 2 * R - R * S30);
    set(this.wpX, this.wpY, 1, uc + sg * R * (1 - S30), lane + 2 * R - R * C30);
    set(this.wpX, this.wpY, 2, uc + sg * R, lane + R);
    set(this.wpX, this.wpY, 3, uk + sg * (R + reach + 2), lane + R);
    this.wpN[v] = 4;
    // Reverse, as the last cart runs: back along the face, a quarter turn into the lane, and down it to the truck edge.
    set(this.outX, this.outY, 0, uk + sg * R, lane + R);
    set(this.outX, this.outY, 1, uk + sg * R * (1 - S30), lane + R * C30);
    set(this.outX, this.outY, 2, uk + sg * R * (1 - C30), lane + R * S30);
    set(this.outX, this.outY, 3, uk, lane);
    set(this.outX, this.outY, 4, uk, GSE[CART].lengthM / 2 + 0.3);
    this.outN[v] = 5;
    this.ti[v] = 0;
    this.state[v] = BayIn;
  }

  /** Drives a vehicle forward along its waypoints; true once it stands on the last one. */
  private stepPath(v: number, xs: Float64Array, ys: Float64Array, n: number, stepM: number): boolean {
    const k = v * MAX_WP + this.ti[v];
    const dx = xs[k] - this.x[v];
    const dy = ys[k] - this.y[v];
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d <= stepM) {
      this.x[v] = xs[k];
      this.y[v] = ys[k];
      if (this.ti[v] + 1 >= n) return true;
      this.ti[v]++;
      return false;
    }
    this.heading[v] = atan2Det(dy, dx);
    this.x[v] += (dx / d) * stepM;
    this.y[v] += (dy / d) * stepM;
    return false;
  }

  /**
   * One tick of a train reversing into its slot. The last cart runs the reverse path backward, and every unit ahead
   * of it is dragged after the one behind it, hitch to hitch, as a train pushed back by its tractor tracks.
   */
  private stepReverse(v: number): boolean {
    const c = this.lastOf(v);
    const k = v * MAX_WP + this.ti[v];
    const dx = this.outX[k] - this.x[c];
    const dy = this.outY[k] - this.y[c];
    const d = Math.sqrt(dx * dx + dy * dy);
    let done = false;
    if (d <= SLOW_STEP_M) {
      this.x[c] = this.outX[k];
      this.y[c] = this.outY[k];
      if (this.ti[v] + 1 >= this.outN[v]) done = true;
      else this.ti[v]++;
    } else {
      // A cart faces the way it is towed, so backing up it faces away from where it goes.
      this.heading[c] = atan2Det(-dy, -dx);
      this.x[c] += (dx / d) * SLOW_STEP_M;
      this.y[c] += (dy / d) * SLOW_STEP_M;
    }
    for (let j = c; this.lead[j] >= 0; j = this.lead[j]) {
      const i = this.lead[j];
      const front = GSE[this.kind[j]].lengthM / 2 + GROUND.train.hitchGapM;
      const px = this.x[j] + cosLut(this.heading[j]) * front;
      const py = this.y[j] + sinLut(this.heading[j]) * front;
      const ex = this.x[i] - px;
      const ey = this.y[i] - py;
      const e = Math.sqrt(ex * ex + ey * ey);
      if (e < 1e-6) continue;
      const half = GSE[this.kind[i]].lengthM / 2;
      this.x[i] = px + (ex / e) * half;
      this.y[i] = py + (ey / e) * half;
      this.heading[i] = atan2Det(ey, ex);
    }
    return done;
  }

  /** A train in its slot starts loading or unloading: one batch of bags at the bay's rate per bag. */
  private startSlotWork(v: number): void {
    const trips = this.host!.trips!;
    const bags = trips.bags(this.tripSer[v], this.trip[v] === TRIP_ARR);
    this.tripT[v] = bags > 0 ? gameSecondsToTicks(bags * BAGGAGE.bay.loadSecondsPerBag) : 1;
    this.state[v] = BayWork;
  }

  /** Counts down the work at the slot, then hands the bags over and drives out to the connection point. */
  private stepSlotWork(v: number): void {
    const trips = this.host!.trips!;
    if (this.tripT[v] > 0) {
      this.tripT[v]--;
      return;
    }
    if (this.trip[v] === TRIP_ARR) {
      // A full bay keeps the train at its slot until the carousel takes bags away (docs/BAGGAGE.md 4.5).
      if (!trips.dropOff(this.tripSer[v], false)) return;
    } else {
      trips.pickUp(this.tripSer[v]);
    }
    const f = trips.frame(this.tripBay[v]);
    if (!f) {
      this.abortTrip(v);
      return;
    }
    const lane = BAGGAGE.bay.stagingLaneM;
    const R = BAGGAGE.bay.turnRadiusM;
    const uc = f.widthM / 2;
    const uk = BAGGAGE.bay.slotWidthM * (this.slot[v] + 0.5);
    const set = (i: number, u: number, w: number): void => {
      const p = bayPoint(f, u, w);
      this.wpX[v * MAX_WP + i] = p.x;
      this.wpY[v * MAX_WP + i] = p.y;
    };
    set(0, uk, lane + R);
    set(1, (uk + uc) / 2, lane + 1.6 * R);
    const c = bayPoint(f, uc, lane + 2 * R);
    this.wpX[v * MAX_WP + 2] = c.x;
    this.wpY[v * MAX_WP + 2] = c.y;
    this.wpN[v] = 3;
    this.ti[v] = 0;
    this.state[v] = BayOut;
  }

  /** At the connection point after the slot: an arrival train drives home, a departure train to its stand. */
  private leaveBay(v: number): void {
    const host = this.host!;
    const roads = host.roads;
    this.slot[v] = -1;
    this.tripLeg[v] = LEG_FROM_BAY;
    const b = this.tripBay[v];
    if (this.trip[v] === TRIP_ARR) {
      const r = roads.depotBayRoute(b);
      if (!roads.bayConnected(b)) {
        this.free(v);
        return;
      }
      this.rStand[v] = r;
      this.rVer[v] = roads.version;
      this.ri[v] = roads.outStart[r];
      this.state[v] = RoadOut;
      return;
    }
    const a = this.owner[v];
    const s = a >= 0 ? host.standIndexOf(a) : -1;
    if (!roads.tripOk(s) || roads.standBay[s] !== b || host.trips!.serialOf(a) !== this.tripSer[v]) {
      host.trips!.putBack(this.tripSer[v]);
      if (a >= 0) this.depSent[a] = -1;
      this.free(v);
      return;
    }
    const r = roads.bayRoute(s);
    this.rStand[v] = r;
    this.rVer[v] = roads.version;
    this.ri[v] = roads.inStart[r];
    this.state[v] = RoadIn;
  }

  /** A departure train at its stand's road point takes the crew's stand path to the dock, or goes away when its flight left. */
  private trainAtStand(v: number): void {
    const host = this.host!;
    const a = this.owner[v];
    const st = a >= 0 ? this.traffic.state[a] : -1;
    if (a < 0 || st !== AcState.Turnaround || host.trips!.serialOf(a) !== this.tripSer[v]) {
      this.free(v);
      return;
    }
    if (this.tripLeg[v] !== LEG_STAND) {
      const s = host.standIndexOf(a);
      this.dockPathFor(v, a, TRACTOR, s);
      this.tripLeg[v] = LEG_STAND;
      // Home from the stand is the depot route of the stand, as for the rest of the crew.
      this.rStand[v] = host.roads.standRoad[s] === 1 ? s : -1;
      this.rVer[v] = host.roads.version;
    }
    this.reachStand(v);
  }

  /** Ends a trip the road net no longer carries: arriving bags go into the bay, departing bags back to it, and the train goes. */
  private abortTrip(v: number): void {
    const trips = this.host?.trips;
    if (trips) {
      if (this.trip[v] === TRIP_ARR) trips.dropOff(this.tripSer[v], true);
      else if (this.tripLeg[v] >= LEG_FROM_BAY) trips.putBack(this.tripSer[v]);
    }
    if (this.trip[v] === TRIP_DEP && this.owner[v] >= 0) this.depSent[this.owner[v]] = -1;
    this.free(v);
  }

  /** The train no longer belongs to its aircraft once it is on its way to the bay, so it never holds up the pushback. */
  private disown(v: number): void {
    for (let c = v; c >= 0; c = this.tail[c]) this.owner[c] = -1;
  }

  /** Puts a vehicle the given distance along a lane from its first point, heading along it, with ri on the next point. */
  private placeAlong(v: number, roads: RoadNet, from: number, end: number, distM: number): void {
    let left = distM;
    let k = from;
    while (k + 1 < end) {
      const dx = roads.ptX[k + 1] - roads.ptX[k];
      const dy = roads.ptY[k + 1] - roads.ptY[k];
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len >= left || k + 2 === end) {
        const f = len > 0 ? Math.min(1, left / len) : 0;
        this.x[v] = roads.ptX[k] + dx * f;
        this.y[v] = roads.ptY[k] + dy * f;
        this.heading[v] = atan2Det(dy, dx);
        this.ri[v] = k + 1;
        return;
      }
      left -= len;
      k++;
    }
  }

  /** Hangs carts behind a tractor in a straight line along its heading. */
  private hitchCarts(v: number, n: number, counted: boolean): void {
    let lead = v;
    let back = GSE[this.kind[v]].lengthM / 2 + CART_ARM;
    for (let i = 0; i < n; i++) {
      const c = this.alloc();
      if (c < 0) return;
      this.kind[c] = CART;
      this.owner[c] = this.owner[v];
      this.state[c] = Towed;
      this.heading[c] = this.heading[v];
      this.x[c] = this.x[v] - cosLut(this.heading[v]) * back;
      this.y[c] = this.y[v] - sinLut(this.heading[v]) * back;
      this.rStand[c] = this.rStand[v];
      if (counted) {
        this.out[CART]++;
        this.counted[c] = 1;
      }
      this.lead[c] = lead;
      this.tail[lead] = c;
      lead = c;
      back += GSE[CART].lengthM / 2 + GROUND.train.hitchGapM + CART_ARM;
    }
  }

  /**
   * Aircraft frame stations of the stand's road line (the connection point) and of its waiting line, just inside
   * the stand's top edge so a vehicle waiting there is off the road. With no connection point both sit ahead of the nose.
   */
  private roadLines(a: number, s: number, noseX: number, noseY: number, c: number, sn: number, out: Float64Array): void {
    const roads = this.host?.roads;
    if (roads && s >= 0 && s < roads.graph.standConn.length && roads.graph.standConn[s] >= 0) {
      const n = roads.graph.standConn[s];
      const conn = -((roads.graph.nodeX[n] - noseX) * c + (roads.graph.nodeY[n] - noseY) * sn);
      if (conn < 0) {
        out[0] = conn;
        out[1] = conn + roads.connDepthM[s] + STAND_EDGE_IN_M;
        return;
      }
    }
    out[0] = out[1] = -Math.max(8, AIRCRAFT[this.traffic.type[a]].dimensions.lengthM * 0.15);
  }

  private readonly lines = new Float64Array(2);

  /** Queues the crew of a turnaround and sends in the first vehicle on each side. Carts come with the tractor. */
  private spawnCrew(a: number): void {
    this.pending[a] = this.crewAt(a) & ~(1 << CART);
    this.arrPending[a] = 0;
    this.depSent[a] = -1;
    this.last[a * 2 + SIDE_R] = -1;
    this.last[a * 2 + SIDE_L] = -1;
    this.advance(a, SIDE_R);
    this.advance(a, SIDE_L);
  }

  private spawnTug(a: number): void {
    const L = AIRCRAFT[this.traffic.type[a]].dimensions.lengthM;
    const v = this.alloc();
    if (v < 0) return;
    this.kind[v] = TUG;
    this.owner[v] = a;
    this.state[v] = Attached;
    this.lf[v] = 0.5 * L + TUG_AHEAD_M;
    this.wpN[v] = 1;
    this.ti[v] = 0;
  }
}

/** Largest distance from the axis of the polygon edges that cross station y, so a half width or wing reach reads from the outline. */
function extentAt(poly: Poly, y: number): number {
  let m = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    if (p.y === q.y || (p.y - y) * (q.y - y) > 0) continue;
    const x = p.x + ((q.x - p.x) * (y - p.y)) / (q.y - p.y);
    m = Math.max(m, Math.abs(x));
  }
  return m;
}

/**
 * Convex hull, counter clockwise (monotone chain). The clash buffer of a hull equals the buffer of
 * the outline it came from, so the clash checks use hulls and skip sorting the whole outline each call.
 */
function convexHull(points: Poly): Poly {
  const pts = [...points].sort((p, q) => p.x - q.x || p.y - q.y);
  const cross = (o: Pt, a: Pt, b: Pt): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pts[i]) <= 0) upper.pop();
    upper.push(pts[i]);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Axis aligned rectangle with its long axis along the unit vector (ux, uy). */
function rectAt(cx: number, cy: number, ux: number, uy: number, lengthM: number, widthM: number): Pt[] {
  const qx = (ux * lengthM) / 2;
  const qy = (uy * lengthM) / 2;
  const px = (-uy * widthM) / 2;
  const py = (ux * widthM) / 2;
  return [
    { x: cx + qx + px, y: cy + qy + py },
    { x: cx + qx - px, y: cy + qy - py },
    { x: cx - qx - px, y: cy - qy - py },
    { x: cx - qx + px, y: cy - qy + py },
  ];
}

function clashAt(b: AircraftBoundary, g: GseSpec, cx: number, cy: number, ux: number, uy: number): boolean {
  const poly = rectAt(cx, cy, ux, uy, g.lengthM, g.widthM);
  return footprintClash(b.hard, b.over, { poly, heightM: g.heightM, docks: g.docks }, CLEARANCE_M) !== null;
}

/** True when every sample of the drive keeps clear, and the dock pose itself is clear with the dock heading. */
function driveClear(b: AircraftBoundary, g: GseSpec, pts: readonly Pt[], orient: Pt): boolean {
  for (let i = 0; i + 1 < pts.length; i++) {
    const p = pts[i];
    const q = pts[i + 1];
    const len = Math.sqrt((q.x - p.x) ** 2 + (q.y - p.y) ** 2);
    if (len === 0) continue;
    const ux = (q.x - p.x) / len;
    const uy = (q.y - p.y) / len;
    const n = Math.ceil(len / SAMPLE_M);
    for (let s = 0; s < n; s++) {
      const f = s / n;
      if (clashAt(b, g, p.x + (q.x - p.x) * f, p.y + (q.y - p.y) * f, ux, uy)) return false;
    }
  }
  const last = pts[pts.length - 1];
  return !clashAt(b, g, last.x, last.y, orient.x, orient.y);
}

/** Bit of a kit kind only on aircraft at least its minimum length, since shorter aircraft are loaded by hand. */
function kitBit(kind: number, lengthM: number): number {
  return lengthM < (GSE[kind].dock?.minAircraftLengthM ?? 0) ? 0 : 1 << kind;
}

/** Kinds in the turnaround crew of one type. General aviation gets only a refueller, the large ground kit stays at airline stands. */
function crewOf(type: number): number {
  const spec = AIRCRAFT[type];
  const lengthM = spec.dimensions.lengthM;
  let crew = (1 << REFUELLER) | (1 << DISPENSER);
  if (spec.role === 'ga') return crew;
  const seats = spec.capacity.seatsTypical;
  crew |= (1 << GPU) | kitBit(BELT, lengthM) | kitBit(TRACTOR, lengthM) | kitBit(CART, lengthM);
  if (seats >= 40) crew |= 1 << CATERING;
  if (seats >= 8 && seats < 40) crew |= 1 << STAIRS;
  return crew;
}

/** Builds the drive path of every docking kind for every type, once per process, when the first sim is made. */
function prepareDockPaths(): void {
  if (pathsReady) return;
  for (let t = 0; t < TYPES; t++) {
    crewMask[t] = crewOf(t);
    buildPaths(t);
  }
  pathsReady = true;
}

/** Builds the drive path of every kind in the crew of one aircraft type. */
function buildPaths(type: number): void {
  const spec = AIRCRAFT[type];
  const fp = footprintSpecSchema.parse(SPRITE_BASES[spec.sprite.base]);
  const outline = aircraftBoundary(fp);
  const b: AircraftBoundary = { hard: outline.hard.map(convexHull), over: outline.over };
  const coupling = standGeometry(spec).fuelCouplingM;
  const L = spec.dimensions.lengthM;
  const halfSpan = spec.dimensions.wingspanM / 2;
  // Docks already placed on each side, as lateral magnitude, station, and half extents.
  const placed: { side: number; m: number; y: number; across: number; reach: number }[] = [];
  // The pushback tug couples ahead of the nose while the last crew may still be leaving, so its
  // footprint claims the centreline first on both sides and no dock parks against it.
  const tug = GSE[TUG];
  for (const side of [1, -1]) placed.push({ side, m: 0, y: -TUG_AHEAD_M, across: tug.widthM / 2, reach: tug.lengthM / 2 });
  let refuellerPlace: (typeof placed)[number] | null = null;
  const docks: { k: number; sign: number; m: number; y: number; perp: boolean; g: GseSpec }[] = [];
  for (const k of DOCK_ORDER) {
    const g = GSE[k];
    // Only the crew of this type claims a place, so a kit it never gets cannot push another dock outboard.
    if (!g.dock || (crewMask[type] & (1 << k)) === 0) continue;
    const d = g.dock;
    // The dispenser never shares an aircraft with the refueller, so it claims the refueller's place.
    if (k === DISPENSER) {
      const at = placed.findIndex((q) => q === refuellerPlace);
      if (at >= 0) placed.splice(at, 1);
    }
    const sign = d.side === 'R' ? 1 : -1;
    const perp = d.orient === 'perp';
    const across = perp ? g.lengthM / 2 : g.widthM / 2;
    const reach = perp ? g.widthM / 2 : g.lengthM / 2;
    const y = d.station === null ? coupling.u : d.station * L;
    // The outline tapers at the tail and sweeps in the wing, so the widest point under the vehicle's span sets its lateral.
    // The clash buffer reaches the outline diagonally past the span, so the sweep reaches the gap beyond the span too.
    const sweep = reach + GAP_M;
    const widest = (poly: Poly): number => Math.max(extentAt(poly, y - sweep), extentAt(poly, y), extentAt(poly, y + sweep));
    let inner = 0;
    for (const h of b.hard) inner = Math.max(inner, widest(h));
    let base: number;
    if (d.station === null && !(d.underWing && fp.heights.wing > g.heightM)) {
      // Beyond the wingtip, so clear of the wing as well as the hard parts.
      base = Math.max(inner, widest(b.over[0].poly)) + GAP_M + across;
    } else {
      // Under the wing when the wing clears the vehicle, outboard of the engines and fuselage at this station.
      base = inner + GAP_M + across;
    }
    let m = base;
    let moved = true;
    while (moved) {
      moved = false;
      for (const q of placed) {
        if (q.side !== sign) continue;
        // The epsilon keeps a dock pushed to exactly one gap from re-triggering on rounding.
        if (Math.abs(m - q.m) < across + q.across + GAP_M - 1e-9 && Math.abs(y - q.y) < reach + q.reach + GAP_M) {
          m = q.m + q.across + GAP_M + across;
          moved = true;
        }
      }
    }
    if (k === TRACTOR) {
      // A train docks outboard of every dock beside it, carts included aft of the tractor, and a little wider,
      // so it never parks between the fuselage and the belt loader and its corners clear them when it turns out.
      const aft = reach + TRAIN_MAX_M;
      for (const q of placed) {
        if (q.side !== sign || q.m === 0) continue;
        if (q.y + q.reach + GAP_M > y - reach && q.y - q.reach - GAP_M < y + aft) m = Math.max(m, q.m + q.across + GAP_M + across);
      }
      m += GROUND.trainLateralExtraM;
    }
    // The train's claim runs aft of the tractor only, where its carts trail.
    if (k === TRACTOR) placed.push({ side: sign, m, y: y + TRAIN_MAX_M / 2, across, reach: reach + TRAIN_MAX_M / 2 });
    else placed.push({ side: sign, m, y, across, reach });
    if (k === REFUELLER) refuellerPlace = placed[placed.length - 1];
    docks.push({ k, sign, m, y, perp, g });
  }
  // A drive that would clash with the aircraft comes in by the clear station ahead of the nose or behind the tail.
  for (const d of docks) {
    const dock: Pt = { x: d.sign * d.m, y: d.y };
    const stage: Pt = { x: d.sign * (halfSpan + d.g.lengthM / 2 + 2), y: d.y };
    // The clear station is the one ahead of the nose or behind the tail that is nearer the dock.
    const ahead = -d.g.lengthM;
    const behind = L + d.g.lengthM;
    const clearY = Math.abs(d.y - ahead) <= Math.abs(d.y - behind) ? ahead : behind;
    const orient: Pt = d.perp ? { x: 1, y: 0 } : { x: 0, y: 1 };
    let pts: Pt[] = [stage, dock];
    if (!driveClear(b, d.g, pts, orient)) pts = [stage, { x: stage.x, y: clearY }, { x: dock.x, y: clearY }, dock];
    const pk = type * KINDS + d.k;
    if (d.k === TRACTOR) {
      // The train comes round the tail and docks along the fuselage facing the nose, carts trailing aft,
      // then leaves forward and out to the staging line, never back through its own carts.
      const aftY = L + TRAIN_AFT_M;
      const along: Pt = { x: 0, y: 1 };
      const arrive: Pt[] = [{ x: stage.x, y: aftY }, { x: dock.x, y: aftY }, dock];
      if (driveClear(b, d.g, arrive, along)) {
        pts = arrive;
        let leave: Pt[] = [dock, { x: stage.x, y: d.y }];
        for (const rise of TRAIN_LEAVE_RISE_M) {
          const cand = [dock, { x: stage.x, y: d.y - rise }];
          if (driveClear(b, d.g, cand, along)) {
            leave = cand;
            break;
          }
        }
        for (let i = 0; i < leave.length; i++) {
          trainOutX[type * MAX_WP + i] = leave[i].x;
          trainOutY[type * MAX_WP + i] = leave[i].y;
        }
        trainOutN[type] = leave.length;
      }
    }
    for (let i = 0; i < pts.length; i++) {
      pathX[pk * MAX_WP + i] = pts[i].x;
      pathY[pk * MAX_WP + i] = pts[i].y;
    }
    pathN[pk] = pts.length;
    // A perp dock faces the fuselage with its working end, the way it drove in, so it never turns on arrival.
    // A train tractor faces the nose, as it docks along the fuselage.
    dockRel[pk] = d.k === TRACTOR && trainOutN[type] > 0 ? 0 : d.perp ? d.sign * (PI / 2) : 0;
  }
}
