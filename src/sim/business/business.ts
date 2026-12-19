import { planPropWithUse } from '@shared/useArea';
import { apronContains } from '@shared/apronGeom';
import { standBox } from '@shared/clearance';
import { defaultZones } from '@shared/defaultZones';
import { pointInPolygon } from '@shared/geom';
import { standSlot } from '@shared/standGeom';
import { AIRCRAFT } from '@data/aircraft';
import { GSE } from '@data/index';
import { AcState, DIVERT_AIRLINE, FlState, GA_AIRLINE } from '../ops/traffic';
import { takeoffWeight } from '../ops/performance';
import { BAGGAGE, BUSINESS, PROFILES, GROUND, MARKET, STAFF, STAND_ACCESS, SURFACE_SPEC, TURNAROUNDS } from '@data/index';
import { CAUSE_CREW_LEAVING, isVehicleCause } from '@shared/turnaround';
import { airportFireCategory, neededCategory } from '@shared/fireCover';
import {
  LEDGER_CATEGORIES,
  LEDGER_DAYS,
  TICKS_PER_DAY,
  TICKS_PER_MINUTE,
  dayIndex,
  minuteOfDay,
  type Airline,
  type BoardRow,
  type BusinessPayload,
  type FeeLevel,
  type LedgerCategory,
  FIXTURE_KEYS,
  type FixtureKey,
  type Terminal,
  type TerminalGrid,
  type WeatherKind,
} from '@shared/business';
import type { Stand } from '@shared/airfield';
import { terminalIssues } from '@shared/terminalRooms';
import { transitionPads } from '@shared/transitionPads';
import { cellCount, cellIndex, cellOf, cornerWorld, fixtureAnchor, fixtureCells, fixtureCost, floorBounds, newGrid, planEdit, rectWorld, summarize, type TerminalEdit } from '@shared/terminalOps';
import { fixtureNameKey } from '@shared/fixtureNames';
import { growBlocked, growCells, growFixture } from '@shared/fixtureGrow';
import { isLeveled, levelCost,MAX_FIXTURE_LEVEL, upgradeCost, upgradeDays, type FixtureWorks, type LeveledKey } from '@shared/fixtureLevels';
import type { Pt } from '@shared/geom';
import type { WalkGraphView } from '@shared/protocol';
import { DIVERT_LABEL, FIXTURE_COUNT, GA_LABEL, TERMINAL_CELL_M, fixtureKey, isBaggageFixture, TERMINAL_LEVEL_MIN, WALL, ZONE, type Prop, type QueueLine, type StaffRow } from '@shared/business';
import { OPENING_IDS, insertOpening, openingAt } from '@shared/openings';
import { PROP_STEP_M, cellsOfRect, convertLegacyFixtures, propAt, propCost, propRect, propSpec, propTotals } from '@shared/props';
import { LINE_STEP_M, frontCentreM, frontNear, lineAt, planQueueLine, queueFronts, type QueueFront } from '@shared/queueLines';
import { AUD } from '@shared/terminalZones';
import { towerLevelOf } from '@shared/towerBudget';
import { travelatorCostOf } from '@shared/travelator';
import { Tenants, type TenantsSave } from '../market/tenants';
import { Market } from '../market/market';
import type { BuildContext } from '@shared/validate';
import { foldU32 } from '../hash';
import { packTyped, unpackInto } from '../save/pack';
import { applyPatch, copyGrid, type GridCopy, type GridPatch } from '../terminal/gridPatch';
import { buildWalkGraph, updateWalkGraph, WALK_NODE, type WalkGraph } from '../terminal/walkGraph';
import { nearestNode, walkDistance } from '../terminal/walkDistance';
import { buildOverlayData, emptyOverlay, type OverlayData, type OverlayPeople } from '../terminal/overlays';
import { buildServiceNodes, rebuildServiceNodes, serviceJoin, serviceLoad, serviceSave, serviceUpdate, serviceWait, type ServiceNodes, type ServiceSave } from '../terminal/serviceNodes';
import type { Rng } from '../rng';
import type { SiteSpec } from '../world/site';
import type { Airfield } from '../airfield/airfield';
import type { Traffic } from '../ops/traffic';

const CAT_INDEX: Record<LedgerCategory, number> = Object.fromEntries(LEDGER_CATEGORIES.map((c, i) => [c, i])) as Record<LedgerCategory, number>;
const FEE_MULT = [0.8, 1, 1.25] as const;
const FEE_LF = [0.08, 0, -0.08] as const;
const TERMINAL_SEAT_THRESHOLD = 15;
const TOILET_ID = FIXTURE_KEYS.indexOf('toilet') + 1;
/** Rows the flights board and the offers sheet show for scheduled flights. Display only, the sim keeps every flight. */
const SCHEDULE_ROWS = 60;
const MINUTES_PER_DAY = 24 * 60;

export interface BusinessHost {
  getCash(): number;
  book(category: LedgerCategory, amount: number): void;
  emit(code: string): void;
}

/** A gate desk anchor: its grid id, logical cell and world center in meters. */
export interface GateDesk {
  building: number;
  x: number;
  y: number;
  wx: number;
  wy: number;
}

/** Terminals, airlines, flights revenue, daily close, rating, loan and weather. Everything is aggregated. */

/** Logical cells of the zone blocks a fixture edit paints at one anchor (T88), empty for other fixtures. */
function padCellsOf(edit: TerminalEdit, x: number, y: number): [number, number][] {
  const pads = edit.variant >= 1 && edit.variant <= FIXTURE_COUNT ? transitionPads(fixtureKey(edit.variant), edit.level ?? 1, edit.mode ?? 0, x, y, edit.rot ?? 0) : null;
  return pads ? [...pads.intake, ...pads.exit] : [];
}
export class Business {
  version = 0;
  /** Full grids of every terminal building. */
  readonly grids: TerminalGrid[] = [];
  /** Tenant units, brands and applications (T32). */
  readonly tenants: Tenants;
  /** Walking graph of every grid, same order as grids. Derived, never saved. */
  readonly walkGraphs: WalkGraph[] = [];
  /** Counts walk graph rebuilds. Node ids are stale after a change. */
  walkVersion = 0;
  /** Service node tables of every grid, same order as grids. Derived from the grids and the queues in them, never saved. */
  readonly serviceNodes: ServiceNodes[] = [];
  /** Counts service table rebuilds. Node ids are stale after a change. */
  serviceVersion = 0;
  /** Counts per building, rebuilt after every edit. */
  terminals: Terminal[] = [];
  terminalVersion = 0;
    atcCells = 0;
  /** Ground support vehicles owned, by catalog index. They live in depots, so a new game owns none (T60). */
  fleet: number[] = GSE.map(() => 0);
  /** Vehicles out of service through an event, by catalog index (T50). Derived from the event director, never saved. */
  vehiclesOut: ReadonlyMap<number, number> = new Map();
  /** No fuel tanker delivers before this tick (T50). Derived from the event director, never saved. */
  fuelHeldUntil = 0;
  /** Vehicles the depots can hold, set by the sim from the depot count (D18). */
  depotCapacity = 0;
  /** Fuel in the farms in liters, and tankers on the way as due tick and liters pairs (T65, D19). */
  fuelStockL = 0;
  fuelOrders: number[] = [];
  /** Game day from which a fire category below a type's need refuses its flights (T65, user 2026-11-18). */
  fireGraceUntil: number = GROUND.fire.graceDays;

  /** Liters all fuel farms hold. */
  fuelCapacityL(): number {
    const farms = (this.airfield.data.buildings ?? []).filter((b) => b.kind === 'fuelFarm').length;
    return farms * GROUND.fuel.tankCount * GROUND.fuel.tankM3 * 1000;
  }

  /**
   * Hourly fuel check: deliveries that are due fill the tanks, and below the order share tankers are ordered
   * to bring the stock with what is on the way back to full, paid at the buy price when ordered (D19).
   */
  private updateFuel(tick: number): void {
    const cap = this.fuelCapacityL();
    if (this.fuelStockL > cap) this.fuelStockL = cap;
    let inbound = 0;
    const keep: number[] = [];
    for (let i = 0; i < this.fuelOrders.length; i += 2) {
      if (this.fuelOrders[i] <= tick && tick >= this.fuelHeldUntil) this.fuelStockL = Math.min(cap, this.fuelStockL + this.fuelOrders[i + 1]);
      else {
        keep.push(this.fuelOrders[i], this.fuelOrders[i + 1]);
        inbound += this.fuelOrders[i + 1];
      }
    }
    if (keep.length !== this.fuelOrders.length) this.version++;
    this.fuelOrders = keep;
    if (cap === 0 || this.fuelStockL + inbound >= cap * GROUND.fuel.orderBelowShare) return;
    const tankerL = GROUND.fuel.tankerM3 * 1000;
    const n = Math.ceil((cap - this.fuelStockL - inbound) / tankerL);
    const due = tick + GROUND.fuel.leadHours * 60 * TICKS_PER_MINUTE;
    for (let k = 0; k < n; k++) this.fuelOrders.push(due, tankerL);
    this.host.book('fuel', -Math.round(n * tankerL * GROUND.fuel.buyPerL));
    this.host.emit(`fuelOrdered|n=${n}`);
    this.version++;
  }

  /** Takes up to the liters asked from the farms and sells them at the sell price. Returns the liters taken. */
  drawFuel(liters: number): number {
    const got = Math.min(liters, Math.floor(this.fuelStockL));
    if (got <= 0) return 0;
    this.fuelStockL -= got;
    this.host.book('fuel', Math.round(got * GROUND.fuel.sellPerL));
    return got;
  }

  /** Tells traffic the fire category and whether the grace is over. Derived, so the sim also calls it after edits and restores. */
  refreshFire(): void {
    this.traffic.fireCategory = airportFireCategory(this.airfield.data);
    this.traffic.fireEnforced = this.day >= this.fireGraceUntil;
  }

  /** The daily fire check, with a warning while the grace runs and the category falls short of a signed fleet. */
  private updateFire(day: number): void {
    this.refreshFire();
    const cat = this.traffic.fireCategory;
    let needed = 0;
    for (const a of this.airlines) if (a.signed) for (const t of a.fleet) needed = Math.max(needed, neededCategory(AIRCRAFT[t].dimensions.lengthM));
    if (needed > cat && day < this.fireGraceUntil) this.host.emit(`fireGrace|needed=${needed}|available=${cat}|days=${this.fireGraceUntil - day}`);
  }

  /**
   * Depots were built or removed: each new depot brings the starter set (the `start` counts of the gse
   * catalog in business.json, user 2026-11-18), each removed one takes it back as far as it is owned.
   */
  depotsChanged(delta: number): void {
    GSE.forEach((v, i) => {
      const n = (BUSINESS.gse[v.id]?.start ?? 0) * delta;
      this.fleet[i] = Math.max(0, this.fleet[i] + n);
    });
    this.version++;
  }

  /** Vehicles of a kind the depots can send out: the owned fleet less those out of service. */
  available(k: number): number {
    return Math.max(0, (this.fleet[k] ?? 0) - (this.vehiclesOut.get(k) ?? 0));
  }

  /** Buys vehicles for the ground handling fleet. */
  buyGse(kind: string, count: number): string | null {
    const i = GSE.findIndex((v) => v.id === kind);
    const spec = BUSINESS.gse[kind];
    if (i < 0 || !spec) return 'nothingThere';
    const n = Math.max(1, Math.min(20, Math.floor(count)));
    if (this.depotCapacity === 0) return 'noDepot';
    let owned = 0;
    for (const k of this.fleet) owned += k;
    if (owned + n > this.depotCapacity) return `depotFull|max=${this.depotCapacity}`;
    const cost = spec.price * n;
    if (cost > this.host.getCash()) return `insufficientFunds|cost=${cost}`;
    this.host.book('construction', -cost);
    this.fleet[i] += n;
    this.version++;
    return null;
  }

  /** Turnarounds run slower when there are fewer loaders, tugs, fuel and power units than aircraft on stands. */
  private updateServiceLevel(): void {
    const t = this.traffic;
    let busy = 0;
    for (let i = 0; i < 256; i++) if (t.active[i] === 1 && t.state[i] === AcState.Turnaround) busy++;
    let worst = 1;
    for (const id of ['beltloader', 'refueller', 'gpu', 'tug']) {
      const k = GSE.findIndex((v) => v.id === id);
      if (k >= 0 && busy > 0) worst = Math.min(worst, this.available(k) / busy);
    }
    t.serviceSlowdown = 1 + 0.6 * (1 - Math.min(1, worst));
  }

  /** Layout problems of the main terminal building, from the walls, doors and zones laid. */
  roomIssues: string[] = [];
  secureSeating = 0;
  /** Passenger amenities from props (T76), 0 to 1 each: seats against gate desks, ambience against passenger floor. */
  comfortScore = 0;
  ambienceScore = 0;
  /** Wayfinding props against passenger floor, 0 to 1 (T82). */
  wayfindingScore = 0;
  /** Income per daily passenger of every ad prop in passenger zones, best paying first (T82). */
  private adRates: number[] = [];
  /** The airport's share of the vending sales of the running day (T82). Saved. */
  vendingToday = 0;
  /** Servers of every washroom, the summed capacity of their toilet props. */
  private toiletServers = 0;
  /** Summed price of every prop, for upkeep and the demolition refund. */
  private propCost = 0;
  /** True when some building has a gate desk, and whether some building with security and secure seating has none. */
  private anyGateDesk = false;
  private gatelessHall = false;
  private totals: Record<FixtureKey, number> = Object.fromEntries(FIXTURE_KEYS.map((k) => [k, 0])) as Record<FixtureKey, number>;
  readonly airlines: Airline[] = [];
  rating = 25;
  satisfaction = 0.8;
  onTime = 0.9;
  /** Running share of airline turnarounds cleaned by a cleaning depot, and handled with no vehicle or crew delay (T63). */
  cleanScore = 1;
  handlingScore = 1;
  /** Passenger and airline experience, 0 to 1, from the last daily close. Derived, never saved. */
  paxScore = 0;
  airlineScore = 0;
  loan = 0;
  loanOriginal = 0;
  weather: WeatherKind = 'clear';
  private weatherEnd = 0;
  /** Draws the event of a new game day, set by the sim (T50). */
  newDay: ((tick: number) => void) | null = null;
  /** The flat fee of a diverted flight that docks, set by the sim (T50). */
  diversionFee: ((f: number) => number) | null = null;
  private nextTerminalId = 1;
  private day = 0;
  private readonly today = new Float64Array(LEDGER_CATEGORIES.length);
  private readonly history: Float64Array[] = [];
  paxToday = 0;
  flightsToday = 0;
  lostToday = 0;
  /** Passengers of a flight that reached a gate desk in time, set by the sim. Without it no departure passenger flies. */
  boarded: ((f: number) => number) | null = null;
  /** Cause of a vehicle task the aircraft waits on now, 0 when none. Set by the sim (BUG1). */
  vehicleWaitNow: (i: number) => number = () => 0;
  /** Called with the index of a terminal grid after it is demolished, set by the sim. */
  gridRemoved: ((index: number) => void) | null = null;
  /** Called with the building id at the end of every successful terminal edit or demolition, set by the sim. */
  onGridEdited: ((building: number) => void) | null = null;
  /** Share of today's checked bags that were missing, 0 to 1, and the reset after the daily close. Set by the sim (T43). */
  bagMissingShare: (() => number) | null = null;
  bagDayReset: (() => void) | null = null;
  /** Closes the day of passenger satisfaction and returns the mean over the trailing 30 days, 0 to 100, or -1 with no passenger rated. Set by the sim (T67). */
  closePax: (() => number) | null = null;
  /** Daily wages of the hired station staff, set by the sim (T68). */
  staffWages: (() => number) | null = null;
  /** Staffing table of the payload, set by the sim (T68). */
  staffRows: (() => StaffRow[]) | null = null;
  /** Area weighted cleanliness of the passenger rooms of the terminals, 0 to 1 (T81). */
  terminalClean: (() => number) | null = null;
  /** Last closed day of passengers, see BusinessPayload.paxDay. Set by the sim (T67). */
  paxDay: (() => number[]) | null = null;
  /** Last closed day of the arrival journey, see BusinessPayload.arrDay. Set by the sim (T20). */
  arrDay: (() => number[]) | null = null;
  private readonly rng: Rng;
  private readonly marketRng: Rng;
  private readonly serviceRng: Rng;
  private flightPax = new Int32Array(1024);
  private flightDockedAt = new Int32Array(1024);
  readonly market: Market;

  constructor(
    private readonly site: SiteSpec,
    rng: Rng,
    private readonly host: BusinessHost,
    private readonly traffic: Traffic,
    private readonly airfield: Airfield,
  ) {
    this.rng = rng.fork('business');
    this.marketRng = rng.fork('market');
    this.serviceRng = rng.fork('service');
    this.market = new Market(rng, this.marketRng, this.airlines, traffic, {
      emit: (e) => host.emit(e),
      stars: () => this.stars(),
      movementBudget: () => traffic.movementBudget(),
      internationalReady: () => this.internationalReady(),
    });
    this.market.generateAirlines();
    this.tenants = new Tenants(rng, {
      getCash: () => host.getCash(),
      book: (c, a) => host.book(c, a),
      emit: (e) => host.emit(e),
      unitsChanged: () => {
        this.serviceVersion++;
        this.refreshTerminals();
      },
    });
    traffic.hooks = {
      docked: (f) => this.onDocked(f),
      pushback: (f) => this.onPushback(f),
      departed: (f) => this.onDeparted(f),
    };
  }

  // Airlines -----------------------------------------------------------------

  /** Sandbox mode (T35): airlines sign whatever their rating gate. Set by the sim. */
  sandbox = false;

  signAirline(id: number, on: boolean): string | null {
    const r = this.market.sign(id, on, this.sandbox ? Infinity : this.rating, this.traffic.nowTick);
    this.version++;
    return r;
  }

  /** Airport stars from the rating cuts of D27: how many cuts the rating has passed. */
  stars(): number {
    let n = 0;
    for (const c of MARKET.stars.cuts) if (this.rating >= c) n++;
    return n;
  }

  setFee(id: number, level: FeeLevel): void {
    const a = this.airlines.find((x) => x.id === id);
    if (!a) return;
    a.feeLevel = level;
    this.version++;
  }

  private loadFactor(a: Airline): number {
    const city = this.site.city;
    const demand = 0.5 + 0.2 * Math.min(1, city.population / 1500000) + 0.1 * (city.tourismShare + city.businessShare);
    return Math.max(0.3, Math.min(0.95, demand + this.rating / 300 + FEE_LF[a.feeLevel]));
  }

  /** Aircraft types the signed airlines fly, in index order. */
  assignedTypes(): number[] {
    const out = new Set<number>();
    for (const s of this.market.series) if (this.airlines[s.airline]?.signed) out.add(s.typeIdx);
    return [...out].sort((p, q) => p - q);
  }

  // Terminals ----------------------------------------------------------------

  /** Rebuilds counts, totals and the reach sample after any change to the grids. */
  private refreshTerminals(): void {
    this.terminals = this.grids.map(summarize);
    for (const t of this.terminals) t.leased = this.tenants.leasedIn(t.id);
    this.totals = Object.fromEntries(FIXTURE_KEYS.map((k) => [k, 0])) as Record<FixtureKey, number>;
    for (const t of this.terminals) for (const k of FIXTURE_KEYS) this.totals[k] += t.counts[k];
    this.computeFacilities();
    this.terminalVersion++;
    this.version++;
  }

  private computeFacilities(): void {
    let cells = 0;
    let comfort = 0;
    let ambience = 0;
    let area = 0;
    let propCostSum = 0;
    let gateDesks = 0;
    let wayfinding = 0;
    const adRates: number[] = [];
    this.secureSeating = 0;
    this.anyGateDesk = false;
    this.gatelessHall = false;
    for (const g of this.grids) {
      let lanes = 0;
      let gates = 0;
      for (let i = 0; i < g.fixture.length; i++) {
        const f = g.fixture[i];
        if (f === 0) continue;
        const k = fixtureKey(f);
        if (k === 'atc') {
          cells++;
        } else if (k === 'security') lanes++;
        else if (k === 'gateDesk' && g.fixtureRot[i] < 5) gates++;
      }
      const t = propTotals(g);
      const seats = t.secureSeats;
      this.secureSeating += t.secureSeats;
      comfort += t.comfortSeats;
      ambience += t.ambience;
      area += t.passengerAreaM2;
      propCostSum += t.cost;
      wayfinding += t.wayfinding;
      adRates.push(...t.adRates);
      gateDesks += gates;
      if (gates > 0) this.anyGateDesk = true;
      if (seats > 0 && lanes > 0 && gates === 0) this.gatelessHall = true;
    }
    this.atcCells = cells;
    const P = BUSINESS.props;
    this.comfortScore = Math.min(1, comfort / (P.seatsPerGateDesk * Math.max(1, gateDesks)));
    this.ambienceScore = area > 0 ? Math.min(1, ambience / (area / P.ambienceAreaM2)) : 0;
    this.wayfindingScore = area > 0 ? Math.min(1, wayfinding / (area / P.wayfindingAreaM2)) : 0;
    this.adRates = adRates.sort((a, b) => b - a);
    this.propCost = propCostSum;
    // Washrooms are toilet nodes of the service tables, one per room with toilet props (T76).
    let washrooms = 0;
    this.toiletServers = 0;
    for (const sn of this.serviceNodes) {
      for (let k = 0; k < sn.count; k++) {
        if (sn.kind[k] !== TOILET_ID) continue;
        washrooms++;
        this.toiletServers += sn.servers[k]!;
      }
    }
    this.totals.toilet = washrooms;
    let main: TerminalGrid | null = null;
    for (const g of this.grids) if (main === null || cellCountOf(g) > cellCountOf(main)) main = g;
    this.roomIssues = main ? terminalIssues(main) : [];
  }

  /** True when an ATC tower stands and a runway exists. The tower covers the whole site, so there is no range test. */
  get atcOk(): boolean {
    return (this.airfield.data.towers?.length ?? 0) > 0 && this.airfield.data.runways.length > 0;
  }

  /** What still stops flights from working, as string keys for the UI checklist. */
  readiness(): string[] {
    const out: string[] = [];
    if (this.terminals.length === 0) out.push('noTerminal');
    else {
      // Passengers enter and leave through a door on public floor; without one no cohort is ever created (T67 backlog).
      let curb = false;
      for (let i = 0; i < this.grids.length && !curb; i++) curb = this.curbNode(i) >= 0;
      if (!curb) out.push('noCurbDoor');
      if (this.totals.checkIn + this.totals.kiosk === 0) out.push('noCheckIn');
      if (this.totals.security === 0) out.push('noSecurity');
      if (this.secureSeating === 0) out.push('noSeating');
      if (this.anyGateDesk && this.gatelessHall) out.push('noGateDesk');
      for (const k of this.roomIssues) out.push(k);
      if (this.totals.belt + this.totals.carousel === 0) out.push('noBelt');
    }
    if (!this.atcOk) out.push('noAtc');
    return out;
  }

  /**
   * Applies one edit to a terminal building. With `building` below 0 and a foundation edit a new
   * building is started at the given origin. Only floor 0 can be built. Returns a problem code or null.
   */
  terminalBuild(building: number, ox: number, oy: number, headingDeg: number, edit: TerminalEdit, ctx: BuildContext, level = 0): string | null {
    if (level !== 0) return 'floorNotBuildable';
    let grid = building >= 0 ? this.grids.find((g) => g.id === building) : undefined;
    const fresh = grid === undefined;
    if (building >= 0 && !grid) return 'nothingThere';
    if (!grid) {
      if (edit.op !== 'foundation') return 'terminalNeedsFoundation';
      grid = newGrid(this.nextTerminalId, ox, oy, ((Math.round(headingDeg) % 360) + 360) % 360);
    }
    const plan = planEdit(grid, edit, { ctx, af: this.airfield.data, others: this.grids });
    if (plan.problem && plan.changes === 0) return plan.problem.code + argsOf(plan.problem.args);
    if (plan.problem) return plan.problem.code + argsOf(plan.problem.args);
    if (plan.cost > this.host.getCash()) return `insufficientFunds|cost=${plan.cost}`;
    if (plan.cost > 0) this.host.book('construction', -plan.cost);
    plan.apply();
    this.numberNewFixtures(grid);
    const sidesMoved = this.updateSides(grid);
    if (fresh) {
      this.nextTerminalId++;
      this.grids.push(grid);
      const wg = buildWalkGraph(grid);
      this.walkGraphs.push(wg);
      this.serviceNodes.push(buildServiceNodes(grid, wg));
    }
    const id = grid.id;
    if (cellCount(grid) === 0) {
      const i = this.grids.indexOf(grid);
      this.grids.splice(i, 1);
      this.gridRemoved?.(i);
      this.walkGraphs.splice(i, 1);
      this.serviceNodes.splice(i, 1);
      this.bumpTerminals();
    } else if (fresh) {
      this.bumpTerminals();
    } else {
      // Transition fixtures paint zone blocks past their footprint (T88), so the refresh reaches over them too.
      let x0 = Math.min(edit.x0, edit.x1);
      let y0 = Math.min(edit.y0, edit.y1);
      let x1 = Math.max(edit.x0, edit.x1);
      let y1 = Math.max(edit.y0, edit.y1);
      if (edit.op === 'fixture') {
        for (const a of plan.anchors ?? []) {
          for (const [px, py] of padCellsOf(edit, a.x, a.y)) {
            x0 = Math.min(x0, px);
            y0 = Math.min(y0, py);
            x1 = Math.max(x1, px + 1);
            y1 = Math.max(y1, py + 1);
          }
        }
      }
      // A floor edit can move the nearest outer wall of cells far away, and with it their default side (T95).
      if (sidesMoved) this.refreshGrid(id, grid.x0, grid.y0, grid.x0 + grid.w, grid.y0 + grid.h);
      else this.refreshGrid(id, x0, y0, x1, y1);
    }
    this.tenants.prune(this.grids);
    this.onGridEdited?.(id);
    return null;
  }

  /**
   * Rebuilds the derived data of one building after its cells changed inside the rectangle (corners in any order):
   * the walking graph, the service nodes and the terminal counts.
   */
  refreshGrid(building: number, x0: number, y0: number, x1: number, y1: number): void {
    const i = this.grids.findIndex((g) => g.id === building);
    if (i < 0) return;
    const grid = this.grids[i]!;
    if (cellCount(grid) > 0) {
      this.walkGraphs[i] = updateWalkGraph(this.walkGraphs[i]!, grid, Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1));
      this.dropStaleWorks(grid);
      this.serviceNodes[i] = rebuildServiceNodes(this.serviceNodes[i]!, grid, this.walkGraphs[i]!, this.closedCells(grid));
    }
    this.bumpTerminals();
  }

  // Fixture levels (T74) ----------------------------------------------------

  // Default sides of unzoned floor (T95) -----------------------------------

  /** Airfield version the default sides were last worked out for. */
  private sidesAirfield = -1;

  /** True when a point lies on an apron or a stand box: the airside the apron facing walls look onto. */
  private readonly onAirside = (x: number, y: number): boolean => {
    const af = this.airfield.data;
    for (const a of af.aprons) if (apronContains(a, x, y)) return true;
    for (const st of af.stands) {
      const slot = standSlot(st.size);
      if (slot && pointInPolygon(x, y, standBox(st, slot))) return true;
    }
    return false;
  };

  /** Works out the default side of every unzoned cell of one floor. True when any cell changed. */
  private updateSides(g: TerminalGrid): boolean {
    const t = BUSINESS.terminal;
    const next = defaultZones(g, this.onAirside, t.airsideProbeM, t.airsideProbeStepM);
    const prev = g.sides;
    g.sides = next;
    if (!prev || prev.length !== next.length) return true;
    for (let i = 0; i < next.length; i++) if (prev[i] !== next[i]) return true;
    return false;
  }

  /** Aprons or stands changed: floors whose default sides moved get their walking graph and service nodes rebuilt. */
  private airfieldMoved(): void {
    this.sidesAirfield = this.airfield.version;
    let moved = false;
    for (let i = 0; i < this.grids.length; i++) {
      const g = this.grids[i]!;
      if (!this.updateSides(g)) continue;
      moved = true;
      this.walkGraphs[i] = buildWalkGraph(g);
      this.serviceNodes[i] = rebuildServiceNodes(this.serviceNodes[i]!, g, this.walkGraphs[i]!, this.closedCells(g));
    }
    if (moved) this.bumpTerminals();
  }

  /** Fixtures under upgrade works, in the order they started. Saved. */
  fixtureWorks: FixtureWorks[] = [];

  // Fixture numbers and names (T94) ------------------------------------------

  /** Last number taken per fixture id, index 0 unused. Counters only grow, so a demolished number is never reused. */
  private fixtureCounters: number[] = new Array<number>(FIXTURE_COUNT + 1).fill(0);
  /** Custom fixture names keyed by fixtureNameKey. */
  private fixtureNames: Record<string, string> = {};

  /** Takes the next number of a fixture kind. */
  nextFixtureNo(fixtureId: number): number {
    this.fixtureCounters[fixtureId] = (this.fixtureCounters[fixtureId] ?? 0) + 1;
    return this.fixtureCounters[fixtureId]!;
  }

  /**
   * Numbers every fixture of a grid that has none: anchors in cell index order take the next number of their kind and
   * write it on their whole footprint. Runs after every edit that can add fixtures, so numbering follows command order.
   */
  numberNewFixtures(g: TerminalGrid): void {
    for (let i = 0; i < g.fixture.length; i++) {
      const f = g.fixture[i]!;
      if (f === 0 || f > FIXTURE_COUNT || g.fixtureRot[i]! >= 5 || g.fixtureNo[i] !== 0) continue;
      const no = this.nextFixtureNo(f);
      for (const c of fixtureCells(g, i)) g.fixtureNo[c] = no;
    }
  }

  /** Names the fixture covering logical cell (x, y). An empty name after trimming restores the default. */
  renameFixture(building: number, x: number, y: number, name: string): string | null {
    const g = this.grids.find((q) => q.id === building);
    if (!g) return 'nothingThere';
    const a = fixtureAnchor(g, cellIndex(g, x, y));
    if (a < 0) return 'nothingThere';
    const key = fixtureNameKey(g.fixture[a]!, g.fixtureNo[a]!);
    const clean = name.trim().slice(0, BUSINESS.terminal.fixtureNameMax).trim();
    if (clean === '') delete this.fixtureNames[key];
    else this.fixtureNames[key] = clean;
    this.version++;
    return null;
  }

  /** The works on the fixture anchored at logical cell (x, y) of a building, undefined when there are none. */
  worksAt(building: number, x: number, y: number): FixtureWorks | undefined {
    return this.fixtureWorks.find((w) => w.building === building && w.x === x && w.y === y);
  }

  /** Array cells of the anchors of a grid that are closed for works. */
  private closedCells(g: TerminalGrid): number[] {
    const out: number[] = [];
    for (const w of this.fixtureWorks) if (w.building === g.id) out.push(cellIndex(g, w.x, w.y));
    return out;
  }

  /** Forgets the works of fixtures that an edit removed: the anchor no longer holds a leveled fixture at the works' old level. */
  private dropStaleWorks(g: TerminalGrid): void {
    this.fixtureWorks = this.fixtureWorks.filter((w) => {
      if (w.building !== g.id) return true;
      const c = cellIndex(g, w.x, w.y);
      return c >= 0 && g.fixture[c] !== 0 && g.fixtureRot[c] < 5 && isLeveled(fixtureKey(g.fixture[c])) && g.fixtureLevel[c] === w.from;
    });
  }

  /** Anchor array cell of the leveled fixture covering logical cell (x, y) of a grid, -1 when there is none. */
  private leveledAnchor(g: TerminalGrid, x: number, y: number): number {
    const a = fixtureAnchor(g, cellIndex(g, x, y));
    return a >= 0 && isLeveled(fixtureKey(g.fixture[a])) ? a : -1;
  }

  /**
   * Starts the works that raise a fixture one level (T74): pays the difference of the two build costs, closes the
   * fixture, whose queue moves to other fixtures of its kind, and finishes after the family's works days.
   */
  startFixtureUpgrade(building: number, x: number, y: number, tick: number): string | null {
    const g = this.grids.find((q) => q.id === building);
    if (!g) return 'nothingThere';
    const a = this.leveledAnchor(g, x, y);
    if (a < 0) return 'notLeveled';
    const at = cellOf(g, a);
    if (this.worksAt(building, at.x, at.y)) return 'fixtureWorksRunning';
    const key = fixtureKey(g.fixture[a]) as LeveledKey;
    const from = g.fixtureLevel[a];
    if (from >= MAX_FIXTURE_LEVEL) return 'fixtureMaxLevel';
    // A larger footprint needs free cells beside the desk (Revision 6): the check in desk grows to its right.
    if (growBlocked(g, a, from + 1).length > 0) return 'needsRoomRight';
    const cost = upgradeCost(key, from);
    if (cost > this.host.getCash()) return `insufficientFunds|cost=${cost}`;
    this.host.book('construction', -cost);
    g.cost += cost;
    this.fixtureWorks.push({ building, floor: g.level, x: at.x, y: at.y, from, to: from + 1, cost, doneTick: tick + (this.sandbox ? 0 : upgradeDays(key) * TICKS_PER_DAY) });
    this.refreshGrid(building, at.x, at.y, at.x, at.y);
    return null;
  }

  /** Cancels running works: the fixture keeps its old level and reopens, and the price is refunded in full. */
  cancelFixtureUpgrade(building: number, x: number, y: number): string | null {
    const g = this.grids.find((q) => q.id === building);
    if (!g) return 'nothingThere';
    const a = this.leveledAnchor(g, x, y);
    if (a < 0) return 'notLeveled';
    const at = cellOf(g, a);
    const w = this.worksAt(building, at.x, at.y);
    if (!w) return 'noWorks';
    this.fixtureWorks.splice(this.fixtureWorks.indexOf(w), 1);
    this.host.book('construction', w.cost);
    g.cost -= w.cost;
    this.refreshGrid(building, at.x, at.y, at.x, at.y);
    return null;
  }

  /** Finishes the works that are due: the fixture takes its new level on every cell and reopens. Cheap when none run. */
  private finishFixtureWorks(tick: number): void {
    if (this.fixtureWorks.length === 0) return;
    for (let i = 0; i < this.fixtureWorks.length; ) {
      const w = this.fixtureWorks[i]!;
      if (w.doneTick > tick) {
        i++;
        continue;
      }
      this.fixtureWorks.splice(i, 1);
      const g = this.grids.find((q) => q.id === w.building);
      if (!g) continue;
      const a = cellIndex(g, w.x, w.y);
      // The cells beside the desk were free when the works began, so a later edit can have taken them: refund then.
      if (growBlocked(g, a, w.to).length > 0) {
        this.host.book('construction', w.cost);
        g.cost -= w.cost;
        this.refreshGrid(w.building, w.x, w.y, w.x, w.y);
        this.host.emit('fixtureUpgradeBlocked');
        continue;
      }
      const grown = growCells(g, a, w.to);
      growFixture(g, a, w.to);
      const rect = grown.reduce((r, c) => ({ x0: Math.min(r.x0, c.x), y0: Math.min(r.y0, c.y), x1: Math.max(r.x1, c.x), y1: Math.max(r.y1, c.y) }), { x0: w.x, y0: w.y, x1: w.x, y1: w.y });
      this.refreshGrid(w.building, rect.x0, rect.y0, rect.x1, rect.y1);
      this.onGridEdited?.(w.building);
      this.host.emit(`fixtureUpgraded|level=${w.to}`);
    }
  }

  /**
   * Removes the one cell security lanes of a save from before version 35 and refunds their level 1 cost (T74, owner
   * 2026-11-22). Cohorts queued at them are evicted and choose again. Returns the number of lanes removed.
   */
  removeLegacyLanes(lanes: readonly (readonly number[])[]): number {
    let removed = 0;
    for (let gi = 0; gi < this.grids.length; gi++) {
      const g = this.grids[gi]!;
      const cells = lanes[gi] ?? [];
      if (cells.length === 0) continue;
      for (const c of cells) {
        g.fixture[c] = 0;
        g.fixtureRot[c] = 0;
        g.fixtureOff[c] = 0;
        g.fixtureLevel[c] = 0;
        g.fixtureNo[c] = 0;
        g.fixtureMode[c] = 0;
      }
      const refund = cells.length * levelCost('security', 1);
      this.host.book('construction', refund);
      g.cost = Math.max(0, g.cost - refund);
      removed += cells.length;
      this.walkGraphs[gi] = buildWalkGraph(g);
      this.serviceNodes[gi] = rebuildServiceNodes(this.serviceNodes[gi]!, g, this.walkGraphs[gi]!, this.closedCells(g));
    }
    if (removed > 0) this.bumpTerminals();
    return removed;
  }

  /**
   * Gives the check in desks of a save from before version 45 their Revision 6 footprint: a level 2 or 3 desk was one
   * cell and now covers two. A desk whose second cell is not free drops to level 1 and is kept, never deleted, and the
   * price difference to level 1 is refunded (owner, 2026-12-01). Returns the number of desks that dropped and the refund.
   */
  growLegacyDesks(): { dropped: number; refund: number } {
    const desk = FIXTURE_KEYS.indexOf('checkIn') + 1;
    let dropped = 0;
    let refund = 0;
    let any = false;
    for (let gi = 0; gi < this.grids.length; gi++) {
      const g = this.grids[gi]!;
      let changed = false;
      for (let i = 0; i < g.fixture.length; i++) {
        if (g.fixture[i] !== desk || g.fixtureRot[i]! >= 5 || g.fixtureLevel[i]! < 2) continue;
        const level = g.fixtureLevel[i]!;
        if (growBlocked(g, i, level, 1).length > 0) {
          g.fixtureLevel[i] = 1;
          dropped++;
          const back = levelCost('checkIn', level) - levelCost('checkIn', 1);
          refund += back;
          g.cost = Math.max(0, g.cost - back);
        } else {
          growFixture(g, i, level, 1);
        }
        changed = true;
      }
      if (!changed) continue;
      any = true;
      this.walkGraphs[gi] = buildWalkGraph(g);
      this.serviceNodes[gi] = rebuildServiceNodes(this.serviceNodes[gi]!, g, this.walkGraphs[gi]!, this.closedCells(g));
    }
    if (refund > 0) this.host.book('construction', refund);
    if (any) this.bumpTerminals();
    return { dropped, refund };
  }

  // Props (T76) ----------------------------------------------------------------

  /** Places a prop on a floor of a building, paying its price. Returns a problem code or null. */
  placeProp(building: number, p: Prop): string | null {
    const g = this.grids.find((q) => q.id === building);
    if (!g) return 'nothingThere';
    // Queue belts are drawn with the queue line tool since PX5; the kit prop only stands for old saves.
    if (p.asset === PROFILES.walkSample.beltAsset) return 'queueBeltsDrawn';
    const prop: Prop = { asset: p.asset, x: p.x, y: p.y, rot: p.rot };
    const plan = planPropWithUse(g, prop);
    if (plan.problem) return plan.problem.code + argsOf(plan.problem.args);
    if (plan.cost > this.host.getCash()) return `insufficientFunds|cost=${plan.cost}`;
    if (plan.cost > 0) this.host.book('construction', -plan.cost);
    g.props.push(prop);
    this.refreshProp(g, prop);
    return null;
  }

  /** Removes the topmost prop under the point (x, y) in grid meters and refunds its full price, which stands in for undo. */
  removeProp(building: number, x: number, y: number): string | null {
    const g = this.grids.find((q) => q.id === building);
    if (!g) return 'nothingThere';
    const i = propAt(g.props, x, y);
    if (i < 0) return 'nothingThere';
    const [prop] = g.props.splice(i, 1);
    this.host.book('construction', propCost(prop!.asset));
    this.refreshProp(g, prop!);
    return null;
  }

  /** Moves the topmost prop under (x, y) in grid meters to a new corner and turn, free of charge (T85). */
  moveProp(building: number, x: number, y: number, toX: number, toY: number, rot: 0 | 1 | 2 | 3): string | null {
    const g = this.grids.find((q) => q.id === building);
    if (!g) return 'nothingThere';
    const i = propAt(g.props, x, y);
    if (i < 0) return 'nothingThere';
    const [old] = g.props.splice(i, 1);
    const moved: Prop = { asset: old!.asset, x: toX, y: toY, rot };
    const plan = planPropWithUse(g, moved);
    if (plan.problem) {
      g.props.splice(i, 0, old!);
      return plan.problem.code + argsOf(plan.problem.args);
    }
    g.props.splice(i, 0, moved);
    this.refreshProp(g, old!);
    this.refreshProp(g, moved);
    return null;
  }

  // Queue lines (PX5) -----------------------------------------------------------

  /** Draws a queue line, paying its price per meter. Returns a problem code or null. */
  placeQueueLine(building: number, pts: readonly number[]): string | null {
    const g = this.grids.find((q) => q.id === building);
    if (!g) return 'nothingThere';
    const plan = planQueueLine(g, pts);
    if (plan.problem) return plan.problem.code + argsOf(plan.problem.args);
    if (plan.cost > this.host.getCash()) return `insufficientFunds|cost=${plan.cost}`;
    if (plan.cost > 0) this.host.book('construction', -plan.cost);
    g.queueLines.push({ pts: pts.slice(), cost: plan.cost });
    this.refreshQueueLines(g, [pts]);
    return null;
  }

  /** Removes the topmost queue line under (x, y) in grid meters and refunds its price. */
  removeQueueLine(building: number, x: number, y: number): string | null {
    const g = this.grids.find((q) => q.id === building);
    if (!g) return 'nothingThere';
    const i = lineAt(g.queueLines, x, y);
    if (i < 0) return 'nothingThere';
    const [line] = g.queueLines.splice(i, 1);
    this.host.book('construction', line!.cost);
    // The lines after it move down one index, and their lanes carry the index, so their cells change too.
    this.refreshQueueLines(g, [line!.pts, ...g.queueLines.slice(i).map((q) => q.pts)]);
    return null;
  }

  /** Brings the walking graph of grid index gi up to date over the cells under the lines `lines`, in grid meters. */
  private lineWalk(gi: number, g: TerminalGrid, lines: readonly (readonly number[])[]): void {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const pts of lines) {
      for (let k = 0; k + 1 < pts.length; k += 2) {
        x0 = Math.min(x0, pts[k]!);
        x1 = Math.max(x1, pts[k]!);
        y0 = Math.min(y0, pts[k + 1]!);
        y1 = Math.max(y1, pts[k + 1]!);
      }
    }
    // The lane reaches half its width past the line, so one cell beyond covers it.
    if (x0 <= x1) {
      const c = TERMINAL_CELL_M;
      this.walkGraphs[gi] = updateWalkGraph(this.walkGraphs[gi]!, g, Math.floor(x0 / c) - 1, Math.floor(y0 / c) - 1, Math.floor(x1 / c) + 1, Math.floor(y1 / c) + 1);
    }
  }

  /**
   * A line's lane closes its cells to every walk but its own queue (PX9), so the walking graph is brought up to date over
   * the cells under the lines `lines` (grid meters), or rebuilt whole without them, then the service table is rebuilt.
   */
  private refreshQueueLines(g: TerminalGrid, lines?: readonly (readonly number[])[]): void {
    const gi = this.grids.indexOf(g);
    if (!lines) this.walkGraphs[gi] = buildWalkGraph(g);
    else this.lineWalk(gi, g, lines);
    this.serviceNodes[gi] = rebuildServiceNodes(this.serviceNodes[gi]!, g, this.walkGraphs[gi]!, this.closedCells(g));
    this.bumpTerminals();
    this.onGridEdited?.(g.id);
  }

  // Placed fixtures (T85) ------------------------------------------------------

  /** The anchor array cell of the movable fixture covering logical (x, y), or a problem code. */
  private movableAnchor(g: TerminalGrid, x: number, y: number): number | string {
    const a = fixtureAnchor(g, cellIndex(g, x, y));
    if (a < 0) return 'nothingThere';
    if (isBaggageFixture(g.fixture[a]!)) return 'baggageNodeTool';
    const at = cellOf(g, a);
    if (this.worksAt(g.id, at.x, at.y)) return 'fixtureWorksRunning';
    return a;
  }

  /** Clears every cell of the fixture anchored at array cell a and returns the cells with their old values. */
  private liftFixture(g: TerminalGrid, a: number): { cells: number[]; values: number[] } {
    const cells = fixtureCells(g, a);
    const values: number[] = [];
    for (const c of cells) {
      values.push(g.fixture[c]!, g.fixtureRot[c]!, g.fixtureOff[c]!, g.fixtureLevel[c]!, g.fixtureMode[c]!, g.leased[c]!, g.fixtureNo[c]!);
      g.fixture[c] = 0;
      g.fixtureRot[c] = 0;
      g.fixtureOff[c] = 0;
      g.fixtureLevel[c] = 0;
      g.fixtureNo[c] = 0;
      g.fixtureMode[c] = 0;
      g.leased[c] = 0;
    }
    return { cells, values };
  }

  private dropFixture(g: TerminalGrid, lifted: { cells: number[]; values: number[] }): void {
    lifted.cells.forEach((c, k) => {
      const v = lifted.values.slice(k * 7, k * 7 + 7);
      g.fixture[c] = v[0]!;
      g.fixtureRot[c] = v[1]!;
      g.fixtureOff[c] = v[2]!;
      g.fixtureLevel[c] = v[3]!;
      g.fixtureMode[c] = v[4]!;
      g.leased[c] = v[5]!;
      g.fixtureNo[c] = v[6]!;
    });
  }

  /** Refreshes a grid over the logical bounds of some array cells, plus extra logical points. */
  private refreshCells(g: TerminalGrid, cells: readonly number[], extra: readonly { x: number; y: number }[] = []): void {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const add = (x: number, y: number): void => {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    };
    for (const c of cells) {
      const at = cellOf(g, c);
      add(at.x, at.y);
    }
    for (const p of extra) add(p.x, p.y);
    if (x0 === Infinity) return;
    this.refreshGrid(g.id, x0, y0, x1, y1);
    this.tenants.prune(this.grids);
    this.onGridEdited?.(g.id);
  }

  /**
   * Removes the fixture covering logical cell (x, y) and keeps the floor, as erase does for the fixture alone: no
   * refund, and the building's spent total drops by the fixture's price so a later demolition does not refund it.
   */
  removeFixture(building: number, x: number, y: number): string | null {
    const g = this.grids.find((q) => q.id === building);
    if (!g) return 'nothingThere';
    const a = this.movableAnchor(g, x, y);
    if (typeof a === 'string') return a;
    g.cost = Math.max(0, g.cost - fixtureCost(g.fixture[a]!, g.fixtureLevel[a]!));
    const lifted = this.liftFixture(g, a);
    this.refreshCells(g, lifted.cells);
    return null;
  }

  /**
   * Moves the fixture covering logical cell (x, y) so its anchor stands on (toX, toY) facing rot, free of charge, with
   * its level and mode. It must fit there by the same rules as a new fixture, use area included; otherwise nothing changes.
   */
  moveFixture(building: number, x: number, y: number, toX: number, toY: number, rot: 0 | 1 | 2 | 3, ctx: BuildContext): string | null {
    const g = this.grids.find((q) => q.id === building);
    if (!g) return 'nothingThere';
    const a = this.movableAnchor(g, x, y);
    if (typeof a === 'string') return a;
    const variant = g.fixture[a]!;
    const level = g.fixtureLevel[a]!;
    const mode = g.fixtureMode[a]!;
    const no = g.fixtureNo[a]!;
    const lifted = this.liftFixture(g, a);
    const plan = planEdit(g, { op: 'fixture', x0: toX, y0: toY, x1: toX + 1, y1: toY + 1, variant, rot, level, mode }, { ctx, af: this.airfield.data, others: this.grids });
    if (plan.problem || plan.changes === 0) {
      this.dropFixture(g, lifted);
      return plan.problem ? plan.problem.code + argsOf(plan.problem.args) : 'nothingThere';
    }
    plan.apply();
    const now = fixtureCells(g, cellIndex(g, toX, toY));
    for (const c of now) g.fixtureNo[c] = no;
    const pads = padCellsOf({ op: 'fixture', x0: toX, y0: toY, x1: toX + 1, y1: toY + 1, variant, rot, level, mode }, toX, toY).map(([px, py]) => ({ x: px, y: py }));
    this.refreshCells(g, [...lifted.cells, ...now], pads);
    return null;
  }

  /** Rebuilds the derived data of a grid around one prop that came or went. */
  private refreshProp(g: TerminalGrid, p: Prop): void {
    const r = propRect(p)!;
    const c = cellsOfRect(r);
    this.refreshGrid(g.id, c.x0, c.y0, c.x1, c.y1);
    this.onGridEdited?.(g.id);
  }

  /**
   * Turns the seating and toilet fixtures of a save from before version 36 into props (T76, owner 2026-11-22). Cohorts
   * queued at the old toilet blocks are evicted and choose again. Returns the number of cells converted.
   */
  convertLegacyProps(): number {
    let n = 0;
    for (let gi = 0; gi < this.grids.length; gi++) {
      const g = this.grids[gi]!;
      const k = convertLegacyFixtures(g);
      if (k === 0) continue;
      n += k;
      this.walkGraphs[gi] = buildWalkGraph(g);
      this.serviceNodes[gi] = rebuildServiceNodes(this.serviceNodes[gi]!, g, this.walkGraphs[gi]!, this.closedCells(g));
    }
    if (n > 0) this.bumpTerminals();
    return n;
  }

  /**
   * Gives every plain Door byte of a save from before version 47 a medium door opening (T97), in array order. The wall
   * bytes stay as they are, so no walk graph changes. Returns the number of openings added.
   */
  convertLegacyDoors(): number {
    let n = 0;
    for (const g of this.grids) {
      for (const h of [1, 0] as const) {
        const arr = h === 1 ? g.hWall : g.vWall;
        const stride = h === 1 ? g.w : g.w + 1;
        for (let i = 0; i < arr.length; i++) {
          if (arr[i] !== WALL.Door) continue;
          const x = g.x0 + (i % stride);
          const y = g.y0 + Math.floor(i / stride);
          if (openingAt(g, h, x, y) >= 0) continue;
          insertOpening(g, { h, x, y, kind: MEDIUM_DOOR, side: 0, flip: 0 });
          n++;
        }
      }
    }
    return n;
  }

  /**
   * Turns the Queue belts props of a save from before version 46 into queue lines along their lanes (PX5). The lane end
   * nearer a desk front within beltLinkM becomes the head, joined to the centre of that front; corners round to the
   * 0.5 m grid. A belt with no desk front near it is removed and refunded. Returns the number of belts converted.
   */
  convertBeltProps(): number {
    const ws = PROFILES.walkSample;
    let n = 0;
    for (const g of this.grids) {
      const belts = g.props.filter((p) => p.asset === ws.beltAsset);
      if (belts.length === 0) continue;
      g.props = g.props.filter((p) => p.asset !== ws.beltAsset);
      const fronts = queueFronts(g);
      for (const p of belts) {
        n++;
        const line = beltAsLine(p, fronts);
        if (line) g.queueLines.push({ pts: line, cost: propCost(p.asset) });
        else this.host.book('construction', propCost(p.asset));
      }
      this.refreshQueueLines(g);
    }
    return n;
  }

  /** Turns the shop fixtures of a save from before version 39 into tenant units (T32, D31). Returns the units made. */
  convertLegacyShops(): number {
    const n = this.tenants.convertLegacyShops(this.grids);
    if (n === 0) return 0;
    for (let gi = 0; gi < this.grids.length; gi++) {
      const g = this.grids[gi]!;
      this.walkGraphs[gi] = buildWalkGraph(g);
      this.serviceNodes[gi] = rebuildServiceNodes(this.serviceNodes[gi]!, g, this.walkGraphs[gi]!, this.closedCells(g));
    }
    this.bumpTerminals();
    return n;
  }

  /** A visit to a vending machine left the airport `amount`, its sales share of the spend (T82). */
  vendingSale(amount: number): void {
    this.vendingToday += amount;
  }

  /** Ad income of a day with `pax` passengers: one paying slot per paxPerAdSlot passengers, best paying ads first (T82). */
  adIncome(pax: number): number {
    const slots = Math.min(this.adRates.length, Math.floor(pax / BUSINESS.props.paxPerAdSlot));
    let rate = 0;
    for (let k = 0; k < slots; k++) rate += this.adRates[k]!;
    return rate * pax;
  }

  /** A visit to the tenant unit at array cell `cell` of grid index `gi` spent `amount` (T32). */
  tenantSale(gi: number, cell: number, amount: number): void {
    const g = this.grids[gi];
    if (!g || amount <= 0) return;
    const col = cell % g.w;
    this.tenants.sale(g.id, g.x0 + col, g.y0 + (cell - col) / g.w, amount);
  }

  private bumpTerminals(): void {
    this.walkVersion++;
    this.serviceVersion++;
    this.refreshTerminals();
  }

  // Undo history (T85) ---------------------------------------------------------

  /** Id the next new building takes. */
  get nextBuildingId(): number {
    return this.nextTerminalId;
  }

  /** A deep copy of a building's grid for the undo history, null when no grid has that id. */
  captureGrid(id: number): GridCopy | null {
    const g = this.grids.find((q) => q.id === id);
    return g ? copyGrid(g) : null;
  }

  /** Writes one side of an undo patch onto its grid and rebuilds everything derived from it. False when the grid is gone. */
  patchGrid(p: GridPatch, side: 'before' | 'after'): boolean {
    const i = this.gridIndex(p.id);
    if (i < 0) return false;
    const g = this.grids[i]!;
    applyPatch(g, p, side);
    this.numberNewFixtures(g);
    if (cellCount(g) === 0) {
      this.dropGrid(i);
      return true;
    }
    this.updateSides(g);
    this.walkGraphs[i] = buildWalkGraph(g);
    this.dropStaleWorks(g);
    this.serviceNodes[i] = rebuildServiceNodes(this.serviceNodes[i]!, g, this.walkGraphs[i]!, this.closedCells(g));
    this.tenants.prune(this.grids);
    this.bumpTerminals();
    this.onGridEdited?.(g.id);
    return true;
  }

  /** Removes a whole building for an undo or redo step, with no refund: the history books the money. */
  removeGridForHistory(id: number): boolean {
    const i = this.gridIndex(id);
    if (i < 0) return false;
    this.dropGrid(i);
    return true;
  }

  /** Puts a whole building back from a copy for an undo or redo step, appended so other grid indices stay. */
  restoreGridForHistory(copy: GridCopy): boolean {
    if (this.gridIndex(copy.id) >= 0) return false;
    const g = copyGrid(copy);
    this.numberNewFixtures(g);
    this.updateSides(g);
    this.grids.push(g);
    const wg = buildWalkGraph(g);
    this.walkGraphs.push(wg);
    this.serviceNodes.push(buildServiceNodes(g, wg));
    this.nextTerminalId = Math.max(this.nextTerminalId, g.id + 1);
    this.tenants.prune(this.grids);
    this.bumpTerminals();
    this.onGridEdited?.(g.id);
    return true;
  }

  private dropGrid(i: number): void {
    const id = this.grids[i]!.id;
    this.grids.splice(i, 1);
    this.gridRemoved?.(i);
    this.walkGraphs.splice(i, 1);
    this.serviceNodes.splice(i, 1);
    this.fixtureWorks = this.fixtureWorks.filter((w) => w.building !== id);
    this.tenants.prune(this.grids);
    this.bumpTerminals();
    this.onGridEdited?.(id);
  }

  demolishTerminal(id: number): string | null {
    const i = this.grids.findIndex((x) => x.id === id);
    if (i < 0) return 'nothingThere';
    this.host.book('construction', Math.round((this.grids[i].cost + propTotals(this.grids[i]).cost) * 0.25));
    this.grids.splice(i, 1);
    this.gridRemoved?.(i);
    this.walkGraphs.splice(i, 1);
    this.serviceNodes.splice(i, 1);
    this.walkVersion++;
    this.serviceVersion++;
    this.tenants.prune(this.grids);
    this.refreshTerminals();
    this.onGridEdited?.(id);
    return null;
  }

  /** Index of a grid by id, -1 when no grid has that id. */
  private gridIndex(grid: number): number {
    return this.grids.findIndex((g) => g.id === grid);
  }

  /**
   * Joins a cohort to a service node of a grid. False when no grid has that id or the node refuses the cohort.
   * Node ids are stale after serviceVersion changes, so look them up again after an edit.
   */
  serviceJoin(grid: number, node: number, cohort: number, size: number, ahead?: (cohort: number) => boolean): boolean {
    const i = this.gridIndex(grid);
    return i >= 0 && serviceJoin(this.serviceNodes[i]!, node, cohort, size, ahead);
  }

  /** Seconds a person joining a node of a grid now would wait, Infinity when no grid or node has that id. Stale after serviceVersion changes. */
  serviceWait(grid: number, node: number, tick: number): number {
    const i = this.gridIndex(grid);
    return i < 0 ? Infinity : serviceWait(this.serviceNodes[i]!, node, tick);
  }

  /** The service node table of a grid, null when no grid has that id. Stale after serviceVersion changes. */
  serviceTable(grid: number): ServiceNodes | null {
    const i = this.gridIndex(grid);
    return i < 0 ? null : this.serviceNodes[i]!;
  }

  /** Gate desk anchors of every grid in grid then cell order, with their world centers. Rebuilt when serviceVersion changes. */
  private gateDesks: GateDesk[] = [];
  private gateDesksAt = -1;

  private deskList(): GateDesk[] {
    if (this.gateDesksAt === this.serviceVersion) return this.gateDesks;
    this.gateDesksAt = this.serviceVersion;
    this.gateDesks = [];
    for (let i = 0; i < this.grids.length; i++) {
      const g = this.grids[i]!;
      const sn = this.serviceNodes[i]!;
      for (let n = 0; n < sn.count; n++) {
        if (fixtureKey(sn.kind[n]!) !== 'gateDesk') continue;
        const w = cornerWorld(g, sn.lx[n]! + 0.5, sn.ly[n]! + 0.5);
        this.gateDesks.push({ building: g.id, x: sn.lx[n]!, y: sn.ly[n]!, wx: w.x, wy: w.y });
      }
    }
    return this.gateDesks;
  }

  /** True when the logical cell (x, y) of the grid with this id holds the anchor of a gate desk. */
  isGateDesk(building: number, x: number, y: number): boolean {
    return this.deskList().some((d) => d.building === building && d.x === x && d.y === y);
  }

  /** Display number of the stand a flight is assigned to, '0' when it has none. */
  private standNumberOf(f: number): string {
    const stands = this.airfield.data.stands;
    for (let i = 0; i < stands.length; i++) if (stands[i]!.id === this.traffic.fStand[f]) return stands[i]!.number;
    return '0';
  }

  /** The desk a stand is assigned to while that desk still exists, null when the stand is unknown, has no assignment or the desk is gone. */
  assignedGate(standId: number): GateDesk | null {
    const stand = this.airfield.data.stands.find((s) => s.id === standId);
    const want = stand?.gate;
    if (!want) return null;
    return this.deskList().find((d) => d.building === want.building && d.x === want.x && d.y === want.y) ?? null;
  }

  /** The gate desk that boards the stand with this id, as gateFor gives it. Null when the stand is unknown or no desk exists. */
  gateForStand(standId: number): GateDesk | null {
    const stands = this.airfield.data.stands;
    for (let i = 0; i < stands.length; i++) if (stands[i]!.id === standId) return this.gateFor(stands[i]!);
    return null;
  }

  /**
   * The gate desk that boards a stand: its assigned desk while that still exists, else the desk nearest the stand
   * center by straight line (ties to the lowest grid, then the lowest cell). Null when the airport has no gate desk.
   * The returned object is shared, never change it.
   */
  gateFor(stand: Pick<Stand, 'x' | 'y' | 'gate'>): GateDesk | null {
    const desks = this.deskList();
    const want = stand.gate;
    if (want) for (const d of desks) if (d.building === want.building && d.x === want.x && d.y === want.y) return d;
    let best: GateDesk | null = null;
    let bestD = Infinity;
    for (const d of desks) {
      const dist = Math.hypot(d.wx - stand.x, d.wy - stand.y);
      if (dist < bestD) {
        bestD = dist;
        best = d;
      }
    }
    return best;
  }

  /**
   * Read only overlay of one terminal building: people per cell, queue and wait per service node, walking distance
   * per gate. The cohorts are passed in because they depend on the business. Changes no sim state, RNG or hash.
   */
  overlayData(grid: number, tick: number, out: OverlayData, people: OverlayPeople): OverlayData {
    const g = this.grids[grid];
    const sn = this.serviceNodes[grid];
    if (!g || !sn) return emptyOverlay(out, grid);
    return buildOverlayData(out, grid, g.id, g, sn, people, this, tick);
  }

  /** Walking distance in metres between two walk nodes of a grid for an audience, passengers by default, Infinity when no grid has that id. Node ids come from nearestNode and are stale after walkVersion changes. */
  walkDistance(grid: number, fromNode: number, toNode: number, aud: number = AUD.Pax): number {
    for (let i = 0; i < this.grids.length; i++) {
      if (this.grids[i]!.id === grid) return walkDistance(this.walkGraphs[i]!, fromNode, toNode, aud);
    }
    return Infinity;
  }

  /** Walk node a person in array cell cell of a grid starts from, -1 when no grid has that id. Stale after walkVersion changes. */
  nearestNode(grid: number, cell: number): number {
    for (let i = 0; i < this.grids.length; i++) {
      if (this.grids[i]!.id === grid) return nearestNode(this.walkGraphs[i]!, cell);
    }
    return -1;
  }

  /** Copies of the node and edge arrays of a grid's walk graph for the debug overlay, null when no grid has that id. */
  walkGraphView(grid: number): WalkGraphView | null {
    for (let i = 0; i < this.grids.length; i++) {
      if (this.grids[i]!.id !== grid) continue;
      const wg = this.walkGraphs[i]!;
      return {
        grid,
        nodeX: wg.nodeX.slice(),
        nodeY: wg.nodeY.slice(),
        nodeKind: wg.nodeKind.slice(),
        edgeStart: wg.edgeStart.slice(),
        edgeTo: wg.edgeTo.slice(),
      };
    }
    return null;
  }

  private intlReady = false;
  private intlReadyAt = -1;
  private intlReadyWalk = -1;

  /**
   * True when some terminal with a curb holds the whole international flow (T79): a passport booth or eGate in
   * departure mode reachable from the curb, a gate desk in an International zone reachable from it, a booth or eGate in
   * arrival mode reachable from that desk, and a customs channel reachable from that booth with the curb beyond it.
   * Cached per walk and service version.
   */
  internationalReady(): boolean {
    if (this.intlReadyAt === this.serviceVersion && this.intlReadyWalk === this.walkVersion) return this.intlReady;
    this.intlReadyAt = this.serviceVersion;
    this.intlReadyWalk = this.walkVersion;
    this.intlReady = false;
    for (let i = 0; i < this.grids.length && !this.intlReady; i++) this.intlReady = this.intlFlowIn(i);
    return this.intlReady;
  }

  private intlFlowIn(i: number): boolean {
    const curb = this.curbNode(i);
    const t = this.serviceNodes[i];
    const wg = this.walkGraphs[i];
    const g = this.grids[i]!;
    if (curb < 0 || !t || !wg) return false;
    const dep: number[] = [];
    const desk: number[] = [];
    const arr: number[] = [];
    const cus: number[] = [];
    for (let n = 0; n < t.count; n++) {
      if (t.queueCap[n] <= 0) continue;
      const key = fixtureKey(t.kind[n]!);
      const w = t.walkNode[n]!;
      if (key === 'passport' || key === 'eGate') (g.fixtureMode[t.cell[n]!] === 1 ? arr : dep).push(w);
      else if (key === 'gateDesk' && wg.effective[t.cell[n]!] === ZONE.International) desk.push(w);
      else if (key === 'customs') cus.push(w);
    }
    const reach = (from: readonly number[], to: readonly number[]): number[] => to.filter((b) => from.some((a) => Number.isFinite(walkDistance(wg, a, b, AUD.Pax))));
    const back = reach(reach(reach(reach([curb], dep), desk), arr), cus);
    return reach(back, [curb]).length > 0;
  }

  /** Result of arrivalEntry: grid index, walk node of the entry desk, 1 when the route is international. */
  readonly entryOut = new Int32Array(3);

  /**
   * Picks where the passengers of a docked flight enter the terminal (T20 D5) and leaves it in entryOut. An
   * international flight wants a gate desk in an International zone, a domestic one in a Secure zone; an
   * international flight with no International desk falls back to a Secure one with entryOut[2] 0 (Q1 default,
   * the switch is this one branch). False when no gate desk in a grid with a curb can take the flight.
   */
  arrivalEntry(f: number): boolean {
    const stands = this.airfield.data.stands;
    let desk: GateDesk | null = null;
    for (let i = 0; i < stands.length; i++) {
      if (stands[i]!.id === this.traffic.fStand[f]) {
        desk = this.gateFor(stands[i]!);
        break;
      }
    }
    const intl = this.market.isInternational(f);
    if (this.entryInZone(desk, intl ? ZONE.International : ZONE.Secure)) {
      this.entryOut[2] = intl ? 1 : 0;
      return true;
    }
    if (intl && this.entryInZone(desk, ZONE.Secure)) {
      this.entryOut[2] = 0;
      return true;
    }
    return false;
  }

  /** Notice key that names why arrivalEntry refused a flight, so the player is told what to build. */
  private arrivalRefusal(f: number): string {
    let curb = false;
    for (let i = 0; i < this.grids.length && !curb; i++) curb = this.curbNode(i) >= 0;
    if (!curb) return 'arrivalNoCurb';
    if (this.market.isInternational(f)) return 'arrivalNoGate';
    for (let i = 0; i < this.grids.length; i++) {
      const sn = this.serviceNodes[i]!;
      for (let n = 0; n < sn.count; n++) {
        if (fixtureKey(sn.kind[n]!) === 'gateDesk' && this.walkGraphs[i]!.effective[sn.cell[n]!] === ZONE.International) return 'arrivalDomesticAtIntl';
      }
    }
    return 'arrivalNoGate';
  }

  /** Fills entryOut[0..1] with a gate desk whose zone is `want`: the stand's own desk first, then grids and nodes ascending. */
  private entryInZone(desk: GateDesk | null, want: number): boolean {
    if (desk) {
      for (let i = 0; i < this.grids.length; i++) {
        if (this.grids[i]!.id !== desk.building || this.curbNode(i) < 0) continue;
        const sn = this.serviceNodes[i]!;
        for (let n = 0; n < sn.count; n++) {
          if (sn.lx[n] !== desk.x || sn.ly[n] !== desk.y || fixtureKey(sn.kind[n]!) !== 'gateDesk') continue;
          if (this.walkGraphs[i]!.effective[sn.cell[n]!] !== want) break;
          this.entryOut[0] = i;
          this.entryOut[1] = sn.walkNode[n]!;
          return true;
        }
      }
    }
    for (let i = 0; i < this.grids.length; i++) {
      if (this.curbNode(i) < 0) continue;
      const sn = this.serviceNodes[i]!;
      for (let n = 0; n < sn.count; n++) {
        if (sn.queueCap[n]! <= 0 || fixtureKey(sn.kind[n]!) !== 'gateDesk') continue;
        if (this.walkGraphs[i]!.effective[sn.cell[n]!] !== want) continue;
        this.entryOut[0] = i;
        this.entryOut[1] = sn.walkNode[n]!;
        return true;
      }
    }
    return false;
  }

  /** Passengers a flight was served with at docking, 0 for GA and for flights lost to a missing terminal. */
  flightPaxOf(f: number): number {
    return f < 0 ? 0 : this.flightPax[f];
  }

  intlCapacity(): number {
    return this.totals.passport * BUSINESS.modules.passport.capacityPerHour;
  }

  /** The floor bounds of every terminal as world polygons, for the obstacle surfaces. */
  footprints(): Pt[][] {
    const out: Pt[][] = [];
    for (const g of this.grids) {
      const b = floorBounds(g);
      if (b) out.push(rectWorld(g, b.x0, b.y0, b.x1 + 1, b.y1 + 1));
    }
    return out;
  }

  staffCount(): number {
    let s = 0;
    for (const k of ['checkIn', 'security', 'belt', 'toilet', 'atc', 'kiosk', 'bagDrop', 'passport', 'gateDesk'] as const) s += this.totals[k] * BUSINESS.modules[k].staff;
    s += this.airfield.data.stands.length * 1.5;
    if (this.airfield.data.runways.length > 0) s += 4 + this.airfield.data.runways.length * 2;
    return Math.round(s);
  }

  /** Staff the legacy per fixture count includes for fixtures that individual staff now cover (T68). */
  stationPositions(): number {
    let s = 0;
    for (const k of Object.keys(STAFF.stations)) {
      if (k === 'note' || !(k in BUSINESS.modules)) continue;
      const key = k as keyof typeof BUSINESS.modules;
      s += this.totals[key] * BUSINESS.modules[key].staff;
    }
    return s;
  }

  // Hooks from traffic -------------------------------------------------------

  paxFor(f: number): number {
    if (this.traffic.fAirline[f] === DIVERT_AIRLINE) return 0;
    const a = this.traffic.fAirline[f] >= 0 ? this.airlines[this.traffic.fAirline[f]] : null;
    const seats = AIRCRAFT[this.traffic.fType[f]].capacity.seatsTypical;
    const lf = a ? this.loadFactor(a) : 0.7;
    const stage = this.traffic.fStage[f];
    const cut = stage > 0 ? takeoffWeight(AIRCRAFT[this.traffic.fType[f]], stage, lf).payloadFactor : 1;
    return Math.max(0, Math.round(seats * lf * cut));
  }

  private mult(f: number): number {
    const al = this.traffic.fAirline[f];
    return al >= 0 ? FEE_MULT[this.airlines[al].feeLevel] : 1;
  }

  needsTerminal(f: number): boolean {
    return AIRCRAFT[this.traffic.fType[f]].capacity.seatsTypical >= TERMINAL_SEAT_THRESHOLD;
  }

  /** Walk node of the lowest id door of a grid that stands on public floor, the curb where passengers arrive. Index into grids, -1 when there is none. */
  curbNode(grid: number): number {
    const wg = this.walkGraphs[grid];
    if (!wg) return -1;
    for (let n = 0; n < wg.nodeCount; n++) if (wg.nodeKind[n] === WALK_NODE.Door && wg.effective[wg.nodeCell[n]!] === ZONE.Public) return n;
    return -1;
  }

  /**
   * Grid index a flight's passengers use: the eligible grids in index order, picked by flight index. A grid is eligible
   * with a curb and, among its service nodes with queue room, a check in point, a security lane and a gate desk.
   * Returns -1 when no grid is eligible.
   */
  cohortGrid(f: number): number {
    let count = 0;
    for (let i = 0; i < this.grids.length; i++) if (this.servesCohorts(i)) count++;
    if (count === 0) return -1;
    let want = f % count;
    for (let i = 0; i < this.grids.length; i++) {
      if (!this.servesCohorts(i)) continue;
      if (want === 0) return i;
      want--;
    }
    return -1;
  }

  private servesCohorts(grid: number): boolean {
    if (this.curbNode(grid) < 0) return false;
    const t = this.serviceNodes[grid];
    if (!t) return false;
    let checkIn = false;
    let security = false;
    let gate = false;
    for (let n = 0; n < t.count; n++) {
      if (t.queueCap[n] <= 0) continue;
      const key = fixtureKey(t.kind[n]);
      if (key === 'checkIn' || key === 'kiosk') checkIn = true;
      else if (key === 'security') security = true;
      else if (key === 'gateDesk') gate = true;
    }
    return checkIn && security && gate;
  }

  /** Row label for a flight: the airline name, GA for general aviation, Test for the test flights. */
  private airlineLabel(al: number): string {
    if (al >= 0) return this.airlines[al].name;
    if (al === DIVERT_AIRLINE) return DIVERT_LABEL;
    return al === GA_AIRLINE ? GA_LABEL : 'Test';
  }

  private onDocked(f: number): void {
    const t = this.traffic.fType[f];
    const spec = AIRCRAFT[t];
    const m = this.mult(f);
    // General aviation pays landing and parking only, so it carries no passengers. A diversion pays its flat fee
    // instead and keeps its passengers on board (T50).
    const divert = this.traffic.fAirline[f] === DIVERT_AIRLINE;
    const ga = divert || this.traffic.fAirline[f] === GA_AIRLINE;
    if (divert) this.host.book('landing', this.diversionFee?.(f) ?? 0);
    else this.host.book('landing', Math.round((spec.weights.mtowKg / 1000) * BUSINESS.fees.landingPerTonne * m));
    let pax = ga ? 0 : this.paxFor(f);
    if (!ga && this.needsTerminal(f)) {
      if (!this.arrivalEntry(f)) {
        this.lostToday += pax;
        pax = 0;
        this.host.emit(`${this.arrivalRefusal(f)}|stand=${this.standNumberOf(f)}`);
      } else if (this.market.isInternational(f) && this.entryOut[2] === 0) {
        this.host.emit(`intlNoImmigration|stand=${this.standNumberOf(f)}`);
      }
    }
    if (!ga) this.host.book('passengers', Math.round(pax * BUSINESS.fees.passengerArriving * m));
    this.paxToday += pax;
    this.flightPax[f] = pax;
    this.flightDockedAt[f] = this.traffic.nowTick;
    const al = this.traffic.fAirline[f];
    if (al >= 0) this.airlines[al].pax += pax;
    // Lateness feeds the on time score.
    const late = this.traffic.fDelay[f] + this.traffic.fLate[f];
    this.onTime += ((late < 15 * TICKS_PER_MINUTE ? 1 : 0) - this.onTime) * 0.08;
  }

  private onPushback(f: number): void {
    const m = this.mult(f);
    const divert = this.traffic.fAirline[f] === DIVERT_AIRLINE;
    const ga = divert || this.traffic.fAirline[f] === GA_AIRLINE;
    let pax = ga ? 0 : this.paxFor(f);
    if (!ga && this.needsTerminal(f)) {
      // Only passengers who boarded through the terminal fly. The rest miss the flight.
      const served = Math.min(pax, this.boarded ? this.boarded(f) : 0);
      this.lostToday += pax - served;
      pax = served;
    }
    if (!ga) this.host.book('passengers', Math.round(pax * BUSINESS.fees.passengerDeparting * m));
    this.paxToday += pax;
    this.flightsToday++;
    if (this.traffic.fAirline[f] >= 0) {
      const c = this.traffic.fCause[f];
      const handled = isVehicleCause(c) || c === CAUSE_CREW_LEAVING ? 0 : 1;
      this.handlingScore += (handled - this.handlingScore) * TURNAROUNDS.ratingWeight;
    }
    const hours = Math.max(0.25, (this.traffic.nowTick - this.flightDockedAt[f]) / (TICKS_PER_MINUTE * 60));
    if (!divert) this.host.book('parking', Math.round(hours * BUSINESS.fees.parkingPerStandHour * m));
    const al = this.traffic.fAirline[f];
    if (al >= 0) {
      this.airlines[al].pax += pax;
      this.airlines[al].flights++;
      this.market.flightDone(f);
    }
  }

  private onDeparted(f: number): void {
    void f;
  }

  // Daily cycle --------------------------------------------------------------

  /** Called every tick, cheap. Does its work only on day and hour boundaries. */
  update(tick: number): void {
    if (this.airfield.version !== this.sidesAirfield) this.airfieldMoved();
    if (tick % 100 === 0) this.updateServiceLevel();
    if (tick % (60 * TICKS_PER_MINUTE) === 0) this.updateFuel(tick);
    this.finishFixtureWorks(tick);
    if (tick % 10 === 0) for (let i = 0; i < this.serviceNodes.length; i++) serviceUpdate(this.serviceNodes[i]!, tick, this.serviceRng);
    if (tick % TICKS_PER_DAY === dayStartOffset()) this.dailyClose(tick);
    if (this.weather !== 'clear' && tick >= this.weatherEnd) this.setWeather('clear', 0);
  }

  /** Starts a weather event for the ticks, or clears the weather. The event director draws it (T50). */
  setWeather(kind: WeatherKind, ticks: number): void {
    this.weather = kind;
    this.traffic.setWeather(kind);
    if (kind === 'clear') this.host.emit('weatherEnd');
    else {
      this.host.emit(`weatherStart|kind=${kind}`);
      this.weatherEnd = this.traffic.nowTick + ticks;
    }
    this.version++;
  }

  private dailyClose(tick: number): void {
    const d = dayIndex(tick);
    if (d === this.day && tick > 0) return;
    // Close the finished day.
    if (tick > 0) {
      this.chargeDaily();
      this.history.push(Float64Array.from(this.today));
      if (this.history.length > LEDGER_DAYS) this.history.shift();
      this.today.fill(0);
      const rated = this.closePax?.() ?? -1;
      if (rated >= 0) this.satisfaction = rated / 100;
      this.updateRating();
      this.bagDayReset?.();
    }
    // Applications of the new day (T32).
    this.tenants.newDay(d);
    this.day = d;
    this.updateFire(d);
    this.paxToday = 0;
    this.flightsToday = 0;
    this.lostToday = 0;
    // The event of the day, weather included (T50).
    this.newDay?.(tick);
    // The placed series of signed airlines become the day's flights.
    this.market.dailyClose(tick, this.atcOk);
    // Today's flights take free stands now; this runs in the business step, after the airfield copy is current.
    if (this.traffic.autoStands) this.traffic.autoAssign();
    this.version++;
  }

  private chargeDaily(): void {
    const fees = BUSINESS.fees;
    const wages = Math.round((this.staffCount() - this.stationPositions()) * fees.wageStaffPerDay) + (this.staffWages?.() ?? 0);
    this.host.book('wages', -wages);
    // Upkeep: surface percentage of build cost per year, spread over days.
    let upkeep = 0;
    const af = this.airfield.data;
    for (const r of af.runways) upkeep += (r.cost * SURFACE_SPEC[r.surface].upkeepPct) / 100 / 365;
    for (const t of af.taxiways) upkeep += (t.cost * SURFACE_SPEC[t.surface].upkeepPct) / 100 / 365;
    for (const a of af.aprons) upkeep += (a.cost * SURFACE_SPEC[a.surface].upkeepPct) / 100 / 365;
    // Travelators carry no upkeep (owner, 2026-11-23).
    for (const g of this.grids) upkeep += ((g.cost - travelatorCostOf(g)) * 0.5) / 100 / 365;
    upkeep += (this.propCost * BUSINESS.props.upkeepPctPerMonth * 12) / 100 / 365;
    for (const n of this.fleet) upkeep += n * fees.gseUpkeepPerDay;
    for (const b of af.buildings ?? []) upkeep += b.cost * GROUND.buildingUpkeepShare;
    this.host.book('upkeep', -Math.round(upkeep));
    // Tenant rent and the sales share of the closed day (T32).
    this.tenants.chargeDaily(this.paxToday);
    // Vending sales share and ad income of the closed day (T82).
    const vending = Math.round(this.vendingToday);
    if (vending !== 0) this.host.book('vending', vending);
    this.vendingToday = 0;
    const ads = Math.round(this.adIncome(this.paxToday));
    if (ads !== 0) this.host.book('ads', ads);
    if (this.loan > 0) {
      const interest = Math.round((this.loan * fees.interestAnnualPct) / 100 / 365);
      this.host.book('interest', -interest);
      const repay = Math.min(this.loan, Math.ceil(this.loanOriginal / fees.loanTermDays));
      this.loan -= repay;
      this.host.book('loan', -repay);
      if (this.loan <= 0) this.loanOriginal = 0;
    }
  }

  /**
   * The rating follows two experiences (user, 2026-11-17). Passengers judge toilets, shops and food,
   * queues (the share of passengers served in time), punctuality and the amenities of the props (T76); airlines judge ground handling
   * support (turnarounds with no vehicle or crew delay), airside infrastructure and punctuality. Cleanliness joins both (T63).
   * Each experience is the mean of its parts, the rating target the mean of the two.
   */
  /** A turnaround's cleaning ended: it counts as clean only with a cleaning depot on the airfield (user, 2026-11-18). */
  cleanedTurnaround(): void {
    const depot = (this.airfield.data.buildings ?? []).some((b) => b.kind === 'cleaning') ? 1 : 0;
    this.cleanScore += (depot - this.cleanScore) * TURNAROUNDS.ratingWeight;
  }

  private updateRating(): void {
    const leased = this.tenants.leasedCount();
    const hasTerminal = this.terminals.length > 0;
    const toilets = hasTerminal ? Math.min(1, this.toiletServers / BUSINESS.props.toiletServersTarget) : 0;
    const amenities = hasTerminal ? (this.comfortScore + this.ambienceScore + this.wayfindingScore) / 3 : 0;
    const shops = hasTerminal ? Math.min(1, leased / 4) : 0;
    const queues = hasTerminal ? this.satisfaction : 0;
    // Missing bags weigh missingBagWeight each against the bags checked today. With none checked the term is a full score.
    const bagScore = Math.max(0, 1 - BAGGAGE.missingBagWeight * (this.bagMissingShare ? this.bagMissingShare() : 0));
    // Passengers judge cleanliness by the cabins and by the terminal rooms the cleaners keep (T81).
    const clean = hasTerminal && this.terminalClean ? (this.cleanScore + this.terminalClean()) / 2 : this.cleanScore;
    this.paxScore = (toilets + shops + queues + this.onTime + clean + bagScore + amenities) / 7;
    const infra = Math.min(1, this.airfield.data.runways.length * 0.5 + (this.airfield.data.stands.length > 3 ? 0.3 : 0.1));
    this.airlineScore = (this.handlingScore + infra + this.onTime + this.cleanScore) / 4;
    const target = 100 * (this.paxScore + this.airlineScore) / 2;
    this.rating += (target - this.rating) * 0.15;
    this.rating = Math.max(0, Math.min(100, this.rating));
  }

  // Loan ---------------------------------------------------------------------

  takeLoan(amount: number): string | null {
    const a = Math.floor(amount);
    if (a <= 0) return null;
    if (this.loan + a > BUSINESS.fees.loanMax) return `loanLimit|max=${BUSINESS.fees.loanMax - this.loan}`;
    this.loan += a;
    this.loanOriginal += a;
    this.host.book('loan', a);
    this.version++;
    return null;
  }

  repayLoan(amount: number): string | null {
    const a = Math.min(Math.floor(amount), this.loan);
    if (a <= 0) return null;
    if (a > this.host.getCash()) return `insufficientFunds|cost=${a}`;
    this.loan -= a;
    this.host.book('loan', -a);
    if (this.loan <= 0) this.loanOriginal = 0;
    this.version++;
    return null;
  }

  // Ledger -------------------------------------------------------------------

  /** Records a signed amount for today. */
  record(category: LedgerCategory, amount: number): void {
    this.today[CAT_INDEX[category]] += amount;
  }

  private board(tick: number): BoardRow[] {
    const t = this.traffic;
    const rows: BoardRow[] = [];
    const names = ['', 'approach', 'landing', 'taxiIn', 'turnaround', 'pushback', 'taxiOut', 'holding', 'lineUp', 'takeoff'];
    const stands = this.airfield.data.stands;
    for (let i = 0; i < 256 && rows.length < 40; i++) {
      if (t.active[i] === 0 || t.state[i] === AcState.Free) continue;
      const f = t.flight[i];
      const al = f >= 0 ? t.fAirline[f] : -1;
      const stand = stands.find((s) => s.id === t.standId[i]);
      const eta = f >= 0 ? minuteOfDay(t.fEta[f]) : 0;
      const turnMin = f >= 0 ? Math.round(t.fTurn[f] / TICKS_PER_MINUTE) : 0;
      rows.push({
        airline: this.airlineLabel(al),
        type: AIRCRAFT[t.type[i]].icaoType,
        status: names[t.state[i]],
        stand: stand ? stand.number : '',
        eta,
        delayMin: f >= 0 ? Math.round(t.fDelay[f] / TICKS_PER_MINUTE) : 0,
        cause: f >= 0 ? t.fCause[f] : 0,
        causeNow: f >= 0 ? !isVehicleCause(t.fCause[f]) || this.vehicleWaitNow(i) === t.fCause[f] : true,
        stageKm: f >= 0 ? t.fStage[f] : 0,
        flight: f,
        standId: t.standId[i],
        turnMin,
        offBlockMin: (eta + turnMin) % MINUTES_PER_DAY,
        typeIdx: t.type[i],
        startMin: f >= 0 ? t.fEta[f] / TICKS_PER_MINUTE : 0,
        intl: f >= 0 && this.market.isInternational(f),
      });
    }
    for (let f = 0; f < 1024 && rows.length < SCHEDULE_ROWS; f++) {
      if (t.fState[f] !== FlState.Scheduled) continue;
      const al = t.fAirline[f];
      const eta = minuteOfDay(t.fEta[f]);
      const turnMin = Math.round(t.fTurn[f] / TICKS_PER_MINUTE);
      rows.push({
        airline: this.airlineLabel(al),
        type: AIRCRAFT[t.fType[f]].icaoType,
        status: 'scheduled',
        stand: '',
        eta,
        delayMin: Math.round(t.fDelay[f] / TICKS_PER_MINUTE),
        cause: 0,
        causeNow: true,
        stageKm: t.fStage[f],
        flight: f,
        standId: t.fStand[f],
        turnMin,
        offBlockMin: (eta + turnMin) % MINUTES_PER_DAY,
        typeIdx: t.fType[f],
        startMin: t.fEta[f] / TICKS_PER_MINUTE,
        intl: this.market.isInternational(f),
      });
    }
    void tick;
    return rows;
  }

  /** Stand blocks of every flight that holds a stand, four numbers each. Traffic.flightBlock gives each span. */
  private standBlocks(): number[] {
    const out: number[] = [];
    const t = this.traffic;
    for (let f = 0; f < t.fStand.length; f++) {
      if (t.fStand[f] < 0 || !t.occupies(f)) continue;
      const w = t.flightBlock(f);
      out.push(t.fStand[f], f, w.startMin, w.endMin);
    }
    return out;
  }

  payload(tick: number): Omit<BusinessPayload, 'baggage' | 'event'> {
    const stands = this.airfield.data.stands;
    const staffing = this.staffRows?.() ?? [];
    return {
      board: this.board(tick),
      series: this.market.series,
      destinations: this.market.destinations,
      stars: this.stars(),
      paxScore: Math.round(this.paxScore * 100),
      airlineScore: Math.round(this.airlineScore * 100),
      paxDay: this.paxDay?.() ?? [],
      arrDay: this.arrDay?.() ?? [],
      standLinked: stands.map((_, i) => (this.traffic.standLinkedPublic(i) ? 1 : 0)),
      standContact: stands.map((st) => (st.type !== 'contact' || this.gateFor(st) !== null ? 1 : 0)),
      gateDesks: this.deskList().map((d) => ({ building: d.building, x: d.x, y: d.y })),
      standGate: stands.map((st) => {
        const d = this.gateFor(st);
        return d ? this.deskList().indexOf(d) : -1;
      }),
      standFar: stands.map((st) => {
        const d = this.gateFor(st);
        return d && Math.hypot(d.wx - st.x, d.wy - st.y) > STAND_ACCESS.stairsWalkLimitM ? 1 : 0;
      }),
      movementBudget: this.traffic.movementBudget(),
      standBlocks: this.standBlocks(),
      version: this.version,
      day: dayIndex(tick),
      minuteOfDay: minuteOfDay(tick),
      terminals: this.terminals,
      terminalVersion: this.terminalVersion,
      tenants: this.tenants.payload(),
      fixtureNames: { ...this.fixtureNames },
      airlines: this.airlines,
      rating: Math.round(this.rating * 10) / 10,
      satisfaction: Math.round(this.satisfaction * 100) / 100,
      onTimePct: Math.round(this.onTime * 100),
      loan: this.loan,
      staff: Math.round(this.staffCount() - this.stationPositions()) + staffing.reduce((n, r) => n + r.hired, 0),
      staffing,
      weather: this.weather,
      readiness: this.readiness(),
      autoStands: this.traffic.autoStands,
      fleet: this.fleet,
      fuelStockL: Math.round(this.fuelStockL),
      fuelCapacityL: this.fuelCapacityL(),
      fuelInboundL: this.fuelOrders.reduce((sum, v, i) => (i % 2 === 1 ? sum + v : sum), 0),
      fireCategory: this.traffic.fireCategory,
      fireGraceDays: Math.max(0, this.fireGraceUntil - this.day),
      serviceSlowdown: this.traffic.serviceSlowdown,
      intlCapacity: this.intlCapacity(),
      towerLevel: towerLevelOf(this.airfield.data),
      atcQueue: this.traffic.atcQueueLength(),
      history: this.history.map((h) => Array.from(h)),
      today: Array.from(this.today),
      paxToday: this.paxToday,
      flightsToday: this.flightsToday,
      lostPaxToday: this.lostToday,
    };
  }

  saveState(): unknown {
    return {
      fleet: this.fleet, fuelStockL: this.fuelStockL, fuelOrders: this.fuelOrders, fireGraceUntil: this.fireGraceUntil, version: this.version, grids: this.grids.map(saveGrid), airlines: this.airlines, rating: this.rating, satisfaction: this.satisfaction,
      onTime: this.onTime, cleanScore: this.cleanScore, handlingScore: this.handlingScore, loan: this.loan, loanOriginal: this.loanOriginal, weather: this.weather,
      weatherEnd: this.weatherEnd, nextTerminalId: this.nextTerminalId, day: this.day,
      today: Array.from(this.today), history: this.history.map((h) => Array.from(h)), paxToday: this.paxToday,
      flightsToday: this.flightsToday, lostToday: this.lostToday,
      flightPax: packTyped(this.flightPax), flightDockedAt: packTyped(this.flightDockedAt),
      rng: this.rng.getState(), marketRng: this.marketRng.getState(), market: this.market.saveState(),
      service: this.serviceNodes.map(serviceSave), serviceRng: this.serviceRng.getState(), fixtureWorks: this.fixtureWorks.map((w) => ({ ...w })),
      fixtureCounters: this.fixtureCounters.slice(), fixtureNames: { ...this.fixtureNames },
      tenants: this.tenants.saveState(),
      vendingToday: this.vendingToday,
    };
  }

  loadState(raw: unknown): void {
    const o = raw as {
      version: number; grids: SavedGrid[]; airlines: Airline[]; rating: number; satisfaction: number; onTime: number; loan: number;
      loanOriginal: number; weather: WeatherKind; weatherEnd: number; nextTerminalId: number;
      day: number; today: number[]; history: number[][]; paxToday: number; flightsToday: number; lostToday: number;
      flightPax: string; flightDockedAt: string; rng: number; marketRng: number;
      service?: ServiceSave[]; serviceRng?: number;
    };
    const fl = (raw as { fleet?: number[] }).fleet;
    if (fl && fl.length === this.fleet.length) this.fleet = fl.slice();
    const fu = raw as { fuelStockL?: number; fuelOrders?: number[]; fireGraceUntil?: number };
    this.fuelStockL = fu.fuelStockL ?? 0;
    this.fuelOrders = (fu.fuelOrders ?? []).slice();
    this.fireGraceUntil = fu.fireGraceUntil ?? GROUND.fire.graceDays;
    this.grids.length = 0;
    for (const sg of o.grids) this.grids.push(loadGrid(sg));
    for (const g of this.grids) this.updateSides(g);
    this.sidesAirfield = this.airfield.version;
    this.walkGraphs.length = 0;
    for (const g of this.grids) this.walkGraphs.push(buildWalkGraph(g));
    this.walkVersion++;
    const savedCounters = (raw as { fixtureCounters?: number[] }).fixtureCounters ?? [];
    this.fixtureCounters = Array.from({ length: FIXTURE_COUNT + 1 }, (_, i) => savedCounters[i] ?? 0);
    this.fixtureNames = { ...((raw as { fixtureNames?: Record<string, string> }).fixtureNames ?? {}) };
    this.serviceNodes.length = 0;
    this.fixtureWorks =((raw as { fixtureWorks?: FixtureWorks[] }).fixtureWorks ?? []).map((w) => ({ ...w }));
    for (let i = 0; i < this.grids.length; i++) this.serviceNodes.push(buildServiceNodes(this.grids[i]!, this.walkGraphs[i]!, this.closedCells(this.grids[i]!)));
    const savedService = o.service ?? [];
    for (let i = 0; i < this.serviceNodes.length; i++) if (savedService[i]) serviceLoad(this.serviceNodes[i]!, savedService[i]!);
    if (o.serviceRng !== undefined) this.serviceRng.setState(o.serviceRng);
    this.serviceVersion++;
    this.airlines.length = 0;
    this.airlines.push(...o.airlines);
    this.market.loadState((raw as { market: unknown }).market);
    this.rating = o.rating;
    this.satisfaction = o.satisfaction;
    this.onTime = o.onTime;
    const sc = raw as { cleanScore?: number; handlingScore?: number };
    this.cleanScore = sc.cleanScore ?? 1;
    this.handlingScore = sc.handlingScore ?? 1;
    this.loan = o.loan;
    this.loanOriginal = o.loanOriginal;
    this.weather = o.weather;
    this.traffic.setWeather(o.weather);
    this.weatherEnd = o.weatherEnd;
    this.nextTerminalId = o.nextTerminalId;
    this.day = o.day;
    this.today.set(o.today.slice(0, this.today.length));
    this.history.length = 0;
    // Older ledgers have fewer categories; the missing ones count zero.
    for (const h of o.history) {
      const row = new Float64Array(this.today.length);
      row.set(h.slice(0, row.length));
      this.history.push(row);
    }
    this.paxToday = o.paxToday;
    this.vendingToday = (raw as { vendingToday?: number }).vendingToday ?? 0;
    this.flightsToday = o.flightsToday;
    this.lostToday = o.lostToday;
    unpackInto(o.flightPax, this.flightPax, Int32Array);
    unpackInto(o.flightDockedAt, this.flightDockedAt, Int32Array);
    this.rng.setState(o.rng);
    this.marketRng.setState(o.marketRng);
    this.tenants.loadState((raw as { tenants?: TenantsSave }).tenants);
    this.refreshTerminals();
    this.version = Math.max(this.version, o.version + 1);
  }

  hash(h: number): number {
    let acc = foldU32(h, this.grids.length);
    acc = foldU32(acc, Math.floor(this.rating * 100));
    acc = foldU32(acc, this.loan);
    acc = foldU32(acc, this.paxToday);
    acc = foldU32(acc, Math.floor(this.vendingToday * 100));
    acc = foldU32(acc, Math.floor(this.cleanScore * 10000));
    acc = foldU32(acc, Math.floor(this.handlingScore * 10000));
    for (const a of this.airlines) acc = foldU32(acc, a.pax);
    acc = this.market.hash(acc);
    acc = this.tenants.hash(acc);
    for (const g of this.grids) {
      acc = foldU32(foldU32(foldU32(foldU32(acc, g.id), cellCount(g)), g.building), g.level - TERMINAL_LEVEL_MIN);
      for (let i = 0; i < g.fixture.length; i++) {
        if (g.fixture[i] === 0) continue;
        const c = cellOf(g, i);
        acc = foldU32(foldU32(foldU32(acc, c.x + 65536), c.y + 65536), g.fixture[i]);
        // The pairing of two cell fixtures is state. Only nonzero footprints hash, so layouts without them keep their hash.
        if (g.fixtureRot[i] !== 0) acc = foldU32(foldU32(acc, i), g.fixtureRot[i]);
        // Level and mode only hash when they differ from the defaults, so older layouts keep their hash.
        if (g.fixtureLevel[i] > 1 || g.fixtureMode[i] > 0) acc = foldU32(foldU32(acc, g.fixtureLevel[i]), g.fixtureMode[i]);
        if (g.fixtureRot[i]! < 5) acc = foldU32(acc, g.fixtureNo[i]!);
      }
    }
    for (const n of this.fixtureCounters) acc = foldU32(acc, n);
    for (const k of Object.keys(this.fixtureNames).sort()) acc = foldU32(acc, propHashId(`${k}=${this.fixtureNames[k]}`));
    // Props hash in placement order (T76). Grids without props keep their hash.
    for (const g of this.grids) {
      for (const p of g.props) acc = foldU32(foldU32(foldU32(foldU32(acc, propHashId(p.asset)), Math.round(p.x * 2) + 65536), Math.round(p.y * 2) + 65536), p.rot);
    }
    // Queue lines hash in placement order (PX5). Grids without lines keep their hash.
    for (const g of this.grids) {
      for (const q of g.queueLines) {
        acc = foldU32(foldU32(acc, q.pts.length), q.cost % 0xffffffff);
        for (const v of q.pts) acc = foldU32(acc, Math.round(v * 2) + 65536);
      }
    }
    // Openings hash in list order. A default medium door is implied by its Door byte, so it stays out and a converted
    // version 46 save keeps the hash of the run it came from.
    for (const g of this.grids) {
      for (const o of g.openings) if (o.kind !== MEDIUM_DOOR || o.side !== 0 || o.flip !== 0) acc = foldU32(foldU32(foldU32(foldU32(foldU32(acc, o.h + o.kind * 2), o.x + 65536), o.y + 65536), o.side), o.flip);
    }
    for (const w of this.fixtureWorks) acc = foldU32(foldU32(foldU32(foldU32(foldU32(acc, w.building), w.x + 65536), w.y + 65536), w.to), w.doneTick % 0xffffffff);
    // Queues only enter the hash once someone waits, so idle games keep their hashes.
    if (this.serviceNodes.some((sn) => sn.active > 0 || sn.evictedCount > 0)) {
      for (const sn of this.serviceNodes) {
        acc = foldU32(acc, sn.count);
        for (let k = 0; k < sn.count; k++) {
          acc = foldU32(foldU32(foldU32(foldU32(foldU32(acc, sn.kind[k]!), sn.queueLen[k]!), sn.busyUntil[k]!), sn.serving[k]!), sn.servingSize[k]!);
          // The ring in queue order, so the same people in a different order hash differently.
          for (let q = 0; q < sn.qCount[k]!; q++) {
            const slot = k * sn.slots + ((sn.qHead[k]! + q) % sn.slots);
            acc = foldU32(foldU32(acc, sn.qCohort[slot]!), sn.qSize[slot]!);
          }
        }
        acc = foldU32(acc, sn.evictedCount);
        for (let e = 0; e < sn.evictedCount; e++) acc = foldU32(acc, sn.evicted[e]!);
      }
      acc = foldU32(acc, this.serviceRng.getState());
    }
    return foldU32(acc, this.weather.length);
  }
}

/** The tick offset within a day at which midnight falls, since the game starts at 06:00. */
function dayStartOffset(): number {
  return (24 * 60 - 6 * 60) * TICKS_PER_MINUTE;
}

/**
 * The queue line a Queue belts prop of an old save stands for (PX5): its lanes turned as the props layer draws them,
 * corners on the 0.5 m grid, headed at the nearest desk front within beltLinkM of either lane end. Null when no front is near.
 */
function beltAsLine(p: Prop, fronts: readonly QueueFront[]): number[] | null {
  const ws = PROFILES.walkSample;
  const spec = propSpec(p.asset)!;
  const r = propRect(p)!;
  const cx = ((r.sx0 + r.sx1) / 2) * PROP_STEP_M;
  const cy = ((r.sy0 + r.sy1) / 2) * PROP_STEP_M;
  const snap = (v: number): number => Math.round(v / LINE_STEP_M) * LINE_STEP_M;
  const pts = ws.beltPathM.map(([lx, ly]): [number, number] => {
    const dx = lx - spec.size[0] / 2;
    const dy = ly - spec.size[1] / 2;
    const q = p.rot;
    const rx = q === 0 ? dx : q === 1 ? -dy : q === 2 ? -dx : dy;
    const ry = q === 0 ? dy : q === 1 ? dx : q === 2 ? -dy : -dx;
    return [snap(cx + rx), snap(cy + ry)];
  });
  const a = frontNear(fronts, pts[0]![0], pts[0]![1], ws.beltLinkM + TERMINAL_CELL_M);
  const b = frontNear(fronts, pts[pts.length - 1]![0], pts[pts.length - 1]![1], ws.beltLinkM + TERMINAL_CELL_M);
  if (a < 0 && b < 0) return null;
  const da = a < 0 ? Infinity : Math.hypot(frontCentreM(fronts[a]!)[0] - pts[0]![0], frontCentreM(fronts[a]!)[1] - pts[0]![1]);
  const db = b < 0 ? Infinity : Math.hypot(frontCentreM(fronts[b]!)[0] - pts[pts.length - 1]![0], frontCentreM(fronts[b]!)[1] - pts[pts.length - 1]![1]);
  if (db < da) pts.reverse();
  const head = frontCentreM(fronts[db < da ? b : a]!);
  const out = [head[0], head[1]];
  for (const [x, y] of pts) if (x !== out[out.length - 2] || y !== out[out.length - 1]) out.push(x, y);
  return out.length >= 4 ? out : null;
}

const argsOf = (args?: Record<string, string | number>): string => {
  if (!args) return '';
  let out = '';
  for (const k of Object.keys(args).sort()) out += `|${k}=${args[k]}`;
  return out;
};

interface SavedGrid {
  id: number;
  /** Props, since version 36 (T76). */
  props?: Prop[];
  /** Queue lines, since version 46 (PX5). */
  queueLines?: QueueLine[];
  /** Doors and windows as [h, x, y, kind, side, flip], since version 47. */
  openings?: number[][];
  ox: number;
  oy: number;
  headingDeg: number;
  floor: string;
  zone?: string;
  fixture: string;
  fixtureRot: string;
  fixtureOff?: string;
  fixtureLevel?: string;
  /** Fixture numbers, since version 44 (T94). */
  fixtureNo?: string;
  fixtureMode?: string;
  hWall: string;
  vWall: string;
  leased: string;
  cost: number;
  /** Grid bounds; saves before format 6 have a fixed 160 by 160 grid at the origin. */
  x0?: number;
  y0?: number;
  w?: number;
  h?: number;
  /** Saves before format 11 have one floor per building, on level 0. */
  building?: number;
  level?: number;
}

/** Kind index of the medium door, the one an old Door byte stands for. */
const MEDIUM_DOOR = OPENING_IDS.indexOf('door.m');

const cellCountOf = (g: TerminalGrid): number => cellCount(g);

/** A stable 32 bit number for a prop asset id, folded character by character. */
function propHashId(asset: string): number {
  let h = 0;
  for (let i = 0; i < asset.length; i++) h = foldU32(h, asset.charCodeAt(i));
  return h;
}
/** Size of the fixed grid that saves before format 6 used. */
const LEGACY_GRID = 160;

function saveGrid(g: TerminalGrid): SavedGrid {
  return { id: g.id, building: g.building, level: g.level, ox: g.ox, oy: g.oy, headingDeg: g.headingDeg, x0: g.x0, y0: g.y0, w: g.w, h: g.h, floor: packTyped(g.floor), zone: packTyped(g.zone), fixture: packTyped(g.fixture), fixtureRot: packTyped(g.fixtureRot), fixtureOff: packTyped(g.fixtureOff), fixtureLevel: packTyped(g.fixtureLevel), fixtureNo: packTyped(g.fixtureNo), fixtureMode: packTyped(g.fixtureMode), hWall: packTyped(g.hWall), vWall: packTyped(g.vWall), leased: packTyped(g.leased), cost: g.cost, props: g.props.map((p) => ({ ...p })), queueLines: g.queueLines.map((q) => ({ pts: q.pts.slice(), cost: q.cost })), openings: g.openings.map((o) => [o.h, o.x, o.y, o.kind, o.side, o.flip]) };
}

function loadGrid(sg: SavedGrid): TerminalGrid {
  const g = newGrid(sg.id, sg.ox, sg.oy, sg.headingDeg);
  g.building = sg.building ?? sg.id;
  g.level = sg.level ?? 0;
  const x0 = sg.x0 ?? 0;
  const y0 = sg.y0 ?? 0;
  const w = sg.w ?? LEGACY_GRID;
  const h = sg.h ?? LEGACY_GRID;
  Object.assign(g, { x0, y0, w, h, floor: new Uint8Array(w * h), zone: new Uint8Array(w * h), fixture: new Uint8Array(w * h), fixtureRot: new Uint8Array(w * h), fixtureOff: new Uint8Array(w * h), fixtureLevel: new Uint8Array(w * h), fixtureNo: new Uint16Array(w * h), fixtureMode: new Uint8Array(w * h), leased: new Uint8Array(w * h), hWall: new Uint8Array((h + 1) * w), vWall: new Uint8Array(h * (w + 1)) });
  unpackInto(sg.floor, g.floor, Uint8Array);
  if (sg.zone) unpackInto(sg.zone, g.zone, Uint8Array);
  unpackInto(sg.fixture, g.fixture, Uint8Array);
  unpackInto(sg.fixtureRot, g.fixtureRot, Uint8Array);
  if (sg.fixtureOff) unpackInto(sg.fixtureOff, g.fixtureOff, Uint8Array);
  if (sg.fixtureLevel) unpackInto(sg.fixtureLevel, g.fixtureLevel, Uint8Array);
  if (sg.fixtureNo) unpackInto(sg.fixtureNo, g.fixtureNo, Uint16Array);
  if (sg.fixtureMode) unpackInto(sg.fixtureMode, g.fixtureMode, Uint8Array);
  unpackInto(sg.hWall, g.hWall, Uint8Array);
  unpackInto(sg.vWall, g.vWall, Uint8Array);
  unpackInto(sg.leased, g.leased, Uint8Array);
  g.cost = sg.cost;
  g.props = (sg.props ?? []).map((p) => ({ ...p }));
  g.queueLines = (sg.queueLines ?? []).map((q) => ({ pts: q.pts.slice(), cost: q.cost }));
  g.openings = (sg.openings ?? []).map(([h, x, y, kind, side, flip]) => ({ h: h === 1 ? 1 : 0, x: x!, y: y!, kind: kind!, side: side === 1 ? 1 : 0, flip: flip === 1 ? 1 : 0 }));
  return g;
}

