import { AIRFIELD, BUSINESS, GROUND, STAND_ACCESS, STAND_SIZES, SURFACE_SPEC, SURFACE_DATA } from '@data/index';
import { defaultAccepts, sizeCode } from '@shared/standSizes';
import { standBox, standTaxiwayClash } from '@shared/clearance';
import { chooseTaxiLanes, standLeadTaxiways } from '@shared/standFork';
import { standSlot } from '@shared/standGeom';
import {
  ACCEPT_GA,
  validAccepts,
  STAND_UPGRADE,
  codeIndex,
  compassVector,
  towerRect,
  type Apron,
  type AirfieldPayload,
  type BayAnchor,
  type CodeLetter,
  type Runway,
  type Stand,
  type StandSize,
  type StandType,
  type Surface,
  type Taxiway,
  type Tower,
  type ServiceRoad,
  type Depot,
  type Building,
  BUILDING_KINDS,
} from '@shared/airfield';
import { buildingRect, depotRect, roadSnapPoints, segmentRect } from '@shared/roadGraph';
import type { RunwayObstacles } from '@shared/obstacles';
import { padArea, padPolygon, padValue } from '@shared/turnPad';
import { levelForRunways, runwayCapOf, towerBuildCost, towerLevelOf } from '@shared/towerBudget';
import { towerBlocked, towersOverlap } from '@shared/towerGeom';
import { closestOnSegment, segmentIntersection, type Pt } from '@shared/geom';
import { arcLengthAt, cutPolyline } from '@shared/polylineCut';
import { checkPolygon, checkStrip, endpoint, polygonArea, stripGradingCost, type BuildContext, type Problem } from '@shared/validate';
import { excludedType, isPaved, polylineLength, resurfaceCost, runwayReclassNet, runwayUnitCost, runwayWorksDays, surfaceAllowsCode, surfaceChange, surfaceRank, taxiwayArea, tierOf, worksTicks, type RunwayEdit } from '@shared/surfaceRules';
import { snapPolyline, TAXI_TOOL, type SnapHit } from '@shared/pavement/snap';
import { crossingTooClose, sectionPolylines } from '@shared/pavement/sections';
import { apronArea, apronContains, type ApronShape, overlaps, touches } from '@shared/apronGeom';
import {
  MAX_APRON_M2,
  roundApronPt as round05,
  keptPavement,
  GA_BLOCK_BACK_M,
  gaBlockPolygon,
  mergePiece,
  paveBoxes as paveAll,
  REFUND_SHARE,
  removePlan,
  rowSlots,
  roundApronPoly,
  standHeading,
  type PricedBox,
} from '@shared/apronPricing';
import { cellIndex, terminalOverlaps } from '@shared/terminalOps';
import { fixtureKey, type TerminalGrid } from '@shared/business';
import { foldU32 } from '../hash';
import type { Command } from '../commands';
import { rapidExitPoints, runwayFrame } from '@shared/airfieldGeom';
import { assignRunwayNames, assignTaxiNames, deriveNetwork } from './geometry';

/** A heading rounded to a whole degree in [0, 360). */
const wholeHeading = (deg: number): number => ((Math.round(deg) % 360) + 360) % 360;

type ObjType ='runway' | 'taxiway' | 'apron' | 'stand' | 'tower' | 'road' | 'depot' | 'building';
interface Item {
  type: ObjType;
  obj: Runway | Taxiway | Apron | Stand | Tower | ServiceRoad | Depot | Building;
}
interface Op {
  items: Item[];
  /** True when the operation added the items, false when it removed them. */
  added: boolean;
  /** Cash change when the operation was done: negative for spending. */
  cashDelta: number;
  /** Taxiways the operation changed in place, as copies before and after, so undo restores them exactly. */
  swaps?: { before: Taxiway; after: Taxiway }[];
  /** Towers the operation changed in place, as levels before and after, so undo restores them exactly. */
  towerSwaps?: { id: number; before: Tower; after: Tower }[];
  /** Objects the operation removed while adding `items`, such as aprons merged into a new one. */
  replaced?: Item[];
}

export type BuildResult = { cashDelta: number } | Problem;

/** The strip a runway lays: its pavement and shoulders, as four corners. */
function runwayRect(r: Runway): Pt[] {
  const len = Math.hypot(r.x2 - r.x1, r.y2 - r.y1);
  const half = r.widthM / 2 + r.shoulderM;
  const nx = (-(r.y2 - r.y1) / len) * half;
  const ny = ((r.x2 - r.x1) / len) * half;
  return [
    { x: r.x1 + nx, y: r.y1 + ny },
    { x: r.x2 + nx, y: r.y2 + ny },
    { x: r.x2 - nx, y: r.y2 - ny },
    { x: r.x1 - nx, y: r.y1 - ny },
  ];
}

/** The stands of a row and the boxes they pave. */
interface StandRow {
  stands: Stand[];
  boxes: PricedBox[];
}

/** What a command needs to know about the rest of the game: the tick and the aircraft types airlines fly here. */
export interface BuildEnv {
  tick: number;
  assignedTypes: readonly number[];
  /** Terminal buildings, whose floored cells stand and aprons may not cover. Absent means none. */
  terminals?: readonly TerminalGrid[];
  /** Sandbox (T93): every work finishes the instant it is ordered, and runway edits close nothing. */
  instant?: boolean;
}

const NO_ENV: BuildEnv = { tick: 0, assignedTypes: [] };
export const isProblem = <T extends object>(r: T | Problem): r is Problem => 'code' in r;

const TAXI_NAMES = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const MIN_RUNWAY_M = 300;
const MAX_RUNWAY_M = 5000;
const MIN_RUNWAY_SEP_M = 100;
/** Share of the price refunded when a piece of the airfield is demolished or cut out (shared with the preview). */
export { REFUND_SHARE };
/** How far beyond the default a holding position may be moved. */
const MAX_HOLD_EXTRA_M = 250;

/** Stands whose parked box breaks a taxiway clearance, ascending by id. Old saves can hold such stands, so they are flagged, not removed. */
function findClearanceBreaches(af: AirfieldPayload): number[] {
  const out: number[] = [];
  const lanes = chooseTaxiLanes(af.taxiways, af.stands);
  for (const s of af.stands.slice().sort((p, q) => p.id - q.id)) {
    const slot = standSlot(s.size);
    if (!slot) continue;
    if (standTaxiwayClash(standBox(s, slot), standLeadTaxiways(s, af.taxiways, lanes), af.taxiways, AIRFIELD.codes, STAND_SIZES[s.size].wingtipClearanceM)) out.push(s.id);
  }
  return out;
}

function segSegDist(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): number {
  if (segmentIntersection(ax, ay, bx, by, cx, cy, dx, dy) >= 0) return 0;
  const c = { x: 0, y: 0, t: 0 };
  let best = Infinity;
  const test = (px: number, py: number, x1: number, y1: number, x2: number, y2: number): void => {
    closestOnSegment(px, py, x1, y1, x2, y2, c);
    best = Math.min(best, Math.hypot(px - c.x, py - c.y));
  };
  test(ax, ay, cx, cy, dx, dy);
  test(bx, by, cx, cy, dx, dy);
  test(cx, cy, ax, ay, bx, by);
  test(dx, dy, ax, ay, bx, by);
  return best;
}

/** All built airfield objects, with undo and redo. State lives here, changes arrive as commands. */
export class Airfield {
  readonly data: AirfieldPayload = { version: 0, runways: [], taxiways: [], aprons: [], stands: [], holding: [], entries: [], towers: [] };
  private nextId = 1;
  private nameIndex = 0;
  private standNumber = 0;
  private apronNumber = 0;
  private undoStack: Op[] = [];
  private redoStack: Op[] = [];

  /** Bumped when the obstacle results change; they never rebuild the taxi network. */
  obstaclesVersion = 0;
  /** Bumped when a tower is built, upgraded or removed. Towers sit off the taxi network, so this never rebuilds it. */
  towersVersion = 0;
  /** Bumped when a service road or depot is built or removed (T60). They sit off the taxi network, so this never rebuilds it. */
  groundVersion = 0;
  /** Bumped when an in-place edit invalidates the airfield undo and redo stacks. */
  undoResetVersion = 0;

  get version(): number {
    return this.data.version;
  }

  setObstacles(list: RunwayObstacles[]): void {
    this.data.obstacles = list;
    this.obstaclesVersion++;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** Steps on the undo stack, so the shared history (T85) sees when an airfield command recorded one. */
  get undoDepth(): number {
    return this.undoStack.length;
  }

  private clearUndo(): void {
    if (this.undoStack.length > 0 || this.redoStack.length > 0) {
      this.undoStack.length = 0;
      this.redoStack.length = 0;
      this.undoResetVersion++;
    }
  }

  private list(type: ObjType): { id: number }[] {
    switch (type) {
      case 'runway':
        return this.data.runways;
      case 'taxiway':
        return this.data.taxiways;
      case 'apron':
        return this.data.aprons;
      case 'tower':
        return this.towerList;
      case 'road':
        return this.roadList;
      case 'depot':
        return this.depotList;
      case 'building':
        return this.buildingList;
      default:
        return this.data.stands;
    }
  }

  private get towerList(): Tower[] {
    return (this.data.towers ??= []);
  }

  private get roadList(): ServiceRoad[] {
    return (this.data.roads ??= []);
  }

  private get depotList(): Depot[] {
    return (this.data.depots ??= []);
  }

  private get buildingList(): Building[] {
    return (this.data.buildings ??= []);
  }

  private nextTaxiName(): string {
    const i = this.nameIndex++;
    const letter = TAXI_NAMES[i % TAXI_NAMES.length];
    const round = Math.floor(i / TAXI_NAMES.length);
    return round === 0 ? letter : `${letter}${letter}`;
  }

  private refresh(): void {
    assignRunwayNames(this.data.runways);
    assignTaxiNames(this.data.taxiways);
    deriveNetwork(this.data);
    this.data.clearanceBreaches = findClearanceBreaches(this.data);
    this.data.version++;
  }

  /** Rebuilds the taxi network, unless the items are towers only, which never touch it. */
  private refreshFor(items: Item[]): void {
    if (items.length === 0) return;
    if (items.every((it) => it.type === 'tower')) this.towersVersion++;
    else if (items.every((it) => it.type === 'road' || it.type === 'depot' || it.type === 'building')) this.groundVersion++;
    else this.refresh();
  }

  private addItems(items: Item[]): void {
    // Taxiways go in as copies: later edits change list records in place and must not reach the undo snapshot.
    for (const it of items) this.list(it.type).push(it.type === 'taxiway' ? structuredClone(it.obj) : it.obj);
    this.refreshFor(items);
  }

  private removeItems(items: Item[]): void {
    for (const it of items) {
      const l = this.list(it.type);
      const i = l.findIndex((o) => o.id === it.obj.id);
      if (i >= 0) l.splice(i, 1);
    }
    this.refreshFor(items);
  }

  private swapItems(remove: Item[], add: Item[]): void {
    for (const it of remove) {
      const l = this.list(it.type);
      const i = l.findIndex((o) => o.id === it.obj.id);
      if (i >= 0) l.splice(i, 1);
    }
    for (const it of add) this.list(it.type).push(it.type === 'taxiway' ? structuredClone(it.obj) : it.obj);
    this.refreshFor([...remove, ...add]);
  }

  private record(items: Item[], added: boolean, cashDelta: number): BuildResult {
    this.undoStack.push({ items, added, cashDelta });
    this.redoStack.length = 0;
    return { cashDelta };
  }

  /** Adds new objects, charging their summed cost. */
  private place(items: Item[], cash: number): BuildResult {
    let cost = 0;
    for (const it of items) cost += (it.obj as { cost: number }).cost;
    if (cost > cash) return { code: 'insufficientFunds', args: { cost } };
    this.addItems(items);
    return this.record(items, true, -cost);
  }

  /** Executes an airfield command. Returns the cash change or the reason it was refused. */
  execute(cmd: Command, ctx: BuildContext, cash: number, env: BuildEnv = NO_ENV): BuildResult | null {
    switch (cmd.type) {
      case 'buildRunway':
        return this.buildRunway(cmd, ctx, cash);
      case 'buildTaxiway':
        return this.buildTaxiway(cmd, ctx, cash);
      case 'buildRapidExit':
        return this.buildRapidExit(cmd, ctx, cash);
      case 'buildParallelTaxiway':
        return this.buildParallel(cmd, ctx, cash);
      case 'buildApron':
        return this.buildApron(cmd, ctx, cash);
      case 'cutApron':
        return this.removeApron(cmd.polygon, cmd.id);
      case 'removeApronArea':
        return this.removeApron(cmd.polygon);
      case 'extendApron':
        return this.extendApron(cmd, ctx, cash, env);
      case 'buildStands':
        return this.buildStands(cmd, ctx, cash, env);
      case 'buildGaBlock':
        return this.buildGaBlock(cmd, ctx, cash, env);
      case 'demolish':
        return this.demolish(cmd.kind, cmd.id);
      case 'buildTower':
        return this.buildTower(cmd, ctx, cash);
      case 'upgradeTower':
        return this.upgradeTower(cmd.id, cash);
      case 'demolishTower':
        return this.demolishTower(cmd.id);
      case 'buildRoad':
        return this.buildRoad(cmd.points, ctx, cash, env);
      case 'buildDepot':
        return this.buildDepot(cmd, ctx, cash, env);
      case 'buildBuilding':
        return this.buildBuilding(cmd, ctx, cash, env);
      case 'buyFireVehicle':
        return this.buyFireVehicle(cmd.id, cash);
      case 'setTaxiwayProps':
        return this.setTaxiwayProps(cmd);
      case 'resurface':
        return this.resurface(cmd, cash, env);
      case 'reclassTaxiway':
        return this.reclassTaxiway(cmd, ctx, cash, env);
      case 'reverseTaxiway': {
        const t = this.data.taxiways.find((x) => x.id === cmd.id);
        if (!t) return { code: 'nothingThere' };
        t.points = t.points.slice().reverse();
        if (t.preferred) t.preferred = -t.preferred;
        this.clearUndo();
        this.refresh();
        return { cashDelta: 0 };
      }
      case 'setStandProps': {
        const s = this.data.stands.find((x) => x.id === cmd.id);
        if (!s) return { code: 'nothingThere' };
        // A stand takes at least one flight category, so a value with none is refused before anything changes.
        if (cmd.accepts !== undefined && !validAccepts(cmd.accepts)) return { code: 'stand.acceptsNone' };
        if (cmd.closed !== undefined) s.closed = cmd.closed;
        if (cmd.accepts !== undefined) s.accepts = cmd.accepts;
        if (cmd.pushback !== undefined) s.pushback = cmd.pushback;
        this.refresh();
        return { cashDelta: 0 };
      }
      case 'setStandGate': {
        const s = this.data.stands.find((x) => x.id === cmd.id);
        if (!s) return { code: 'nothingThere' };
        if (cmd.building === -1) {
          delete s.gate;
        } else {
          const grid = env.terminals?.find((g) => g.id === cmd.building);
          const at = grid ? cellIndex(grid, cmd.x, cmd.y) : -1;
          // An anchor has fixtureRot below 5, 5 and up is the tail of a two cell fixture.
          if (!grid || at < 0 || grid.fixture[at] === 0 || fixtureKey(grid.fixture[at]) !== 'gateDesk' || grid.fixtureRot[at] >= 5) return { code: 'notGateDesk' };
          s.gate = { building: cmd.building, x: cmd.x, y: cmd.y };
        }
        this.refresh();
        return { cashDelta: 0 };
      }
      case 'startStandUpgrade': {
        const s = this.data.stands.find((x) => x.id === cmd.id);
        if (!s) return { code: 'nothingThere' };
        if (((s.upgrades ?? 0) & STAND_UPGRADE[cmd.upgrade]) !== 0) return { code: 'upgradeBuilt' };
        if (s.upgradeWorks) return { code: 'worksRunning' };
        const spec = STAND_ACCESS.upgrades[cmd.upgrade];
        if (spec.cost > cash) return { code: 'insufficientFunds', args: { cost: spec.cost } };
        s.upgradeWorks = { upgrade: cmd.upgrade, doneTick: env.tick + (env.instant ? 0 : worksTicks(spec.days)) };
        this.refresh();
        return { cashDelta: -spec.cost };
      }
      case 'moveHolding':
        return this.moveHolding(cmd);
      case 'resizeRunway':
        return this.resizeRunway(cmd, ctx, cash, env);
      case 'reclassRunway':
        return this.reclassRunway(cmd, ctx, cash, env);
      case 'turnPad':
        return this.turnPad(cmd, ctx, cash, env);
      case 'editTaxiway':
        return this.editTaxiway(cmd, ctx, cash);
      case 'cutRoad':
        return this.cutRoad(cmd);
      case 'undo':
        return this.undo(cash);
      case 'redo':
        return this.redo(cash);
      default:
        return null;
    }
  }

  private buildRunway(cmd: Extract<Command, { type: 'buildRunway' }>, ctx: BuildContext, cash: number): BuildResult {
    const length = Math.round(cmd.lengthM);
    if (length < MIN_RUNWAY_M || length > MAX_RUNWAY_M) return { code: 'runwayLength', args: { min: MIN_RUNWAY_M, max: MAX_RUNWAY_M } };
    // The tower ladder caps how many runways it can serve (task T40 R5). Without a tower the cap is unlimited.
    const cap = runwayCapOf(towerLevelOf(this.data));
    if (cap >= 0 && this.data.runways.length + 1 > cap) return { code: 'towerRunwayCap', args: { level: levelForRunways(this.data.runways.length + 1) } };
    if (cmd.approach !== 'visual' && !isPaved(cmd.surface)) return { code: 'approachNeedsPaved' };
    const row = AIRFIELD.codes[cmd.code];
    const heading = ((Math.round(cmd.headingDeg) % 360) + 360) % 360;
    const a = { x: round05(cmd.x), y: round05(cmd.y) };
    const b = endpoint(a.x, a.y, heading, length);
    const shoulder = isPaved(cmd.surface) ? row.runwayShoulderM : 0;
    const width = row.runwayWidthM;
    const problem = checkStrip(ctx, [a, b], width + 2 * shoulder);
    if (problem) return problem;
    for (const r of this.data.runways) {
      if (segSegDist(a.x, a.y, b.x, b.y, r.x1, r.y1, r.x2, r.y2) < MIN_RUNWAY_SEP_M) return { code: 'runwayTooClose', args: { min: MIN_RUNWAY_SEP_M } };
    }
    const { pcr, factor } = tierOf(cmd.surface, cmd.tier);
    const area = length * (width + 2 * shoulder);
    const cost = Math.round(area * SURFACE_SPEC[cmd.surface].costPerM2 * factor) + stripGradingCost(ctx, [a, b], width + 2 * shoulder);
    const runway: Runway = {
      id: this.nextId++,
      cost,
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y,
      headingDeg: heading,
      lengthM: length,
      widthM: width,
      shoulderM: shoulder,
      code: cmd.code,
      approach: cmd.approach,
      surface: cmd.surface,
      pcr,
      condition: 100,
      nameA: '',
      nameB: '',
    };
    return this.place([{ type: 'runway', obj: runway }], cash);
  }

  private makeTaxiway(
    points: Pt[],
    code: CodeLetter,
    kind: Taxiway['kind'],
    surface: Surface,
    tier: number,
    name: string,
    ctx: BuildContext,
  ): Taxiway | Problem {
    if (!surfaceAllowsCode(surface, code)) return { code: 'surfaceCode', args: { code } };
    const width = AIRFIELD.codes[code].taxiwayWidthM;
    const problem = checkStrip(ctx, points, width);
    if (problem) return problem;
    const { pcr, factor } = tierOf(surface, tier);
    const area = taxiwayArea({ points, widthM: width, code }, surface);
    const cost = Math.round(area * SURFACE_SPEC[surface].costPerM2 * factor) + stripGradingCost(ctx, points, width);
    return {
      id: this.nextId++,
      cost,
      kind,
      points,
      code,
      widthM: width,
      surface,
      pcr,
      condition: 100,
      oneWay: false,
      preferred: 0,
      closed: false,
      userMaxCode: code,
      maxCode: code,
      speedKmh: kind === 'taxilane' ? 15 : kind === 'rapidExit' ? 60 : 30,
      name,
    };
  }

  /**
   * The taxiway tool (docs/DESIGN_REVISION_2.md section 2.2): points snap to existing nodes, open
   * ends and segments, a segment hit splits that taxiway, and an open end with the same class and
   * surface is continued instead of starting a new taxiway. Undo restores every changed taxiway.
   */
  private buildTaxiway(cmd: Extract<Command, { type: 'buildTaxiway' }>, ctx: BuildContext, cash: number): BuildResult {
    if (cmd.points.length < 2 || cmd.points.length > 60) return { code: 'taxiwayPoints' };
    const snapped = snapPolyline(
      this.data.taxiways,
      cmd.points.map((p) => ({ x: round05(p.x), y: round05(p.y) })),
    );
    if ('problem' in snapped) return { code: snapped.problem, args: { min: TAXI_TOOL.minNodeGapM } };
    const pts = snapped.points;
    if (crossingTooClose(pts, this.data.taxiways)) return { code: 'nodesTooClose', args: { min: TAXI_TOOL.minNodeGapM } };
    if (polylineLength(pts) > 8000) return { code: 'taxiwayTooLong', args: { max: 8000 } };
    const t = this.makeTaxiway(pts, cmd.code, cmd.kind, cmd.surface, cmd.tier, this.nextTaxiName(), ctx);
    if (!('points' in t)) {
      this.nameIndex--;
      return t;
    }
    if (t.cost > cash) {
      this.nameIndex--;
      return { code: 'insufficientFunds', args: { cost: t.cost } };
    }
    const before = new Map<number, Taxiway>();
    const touch = (x: Taxiway): void => {
      if (!before.has(x.id)) before.set(x.id, structuredClone(x));
    };
    // Splits, last segment first so earlier indexes stay valid.
    const splits = snapped.hits.filter((h): h is SnapHit => h !== null && h.kind === 'segment');
    splits.sort((p, q) => p.taxiwayId - q.taxiwayId || q.index - p.index || q.along - p.along);
    for (const h of splits) {
      const other = this.data.taxiways.find((x) => x.id === h.taxiwayId);
      if (!other) continue;
      touch(other);
      other.points.splice(h.index + 1, 0, { x: h.p.x, y: h.p.y });
    }
    // Continue an open end of a taxiway of the same kind instead of starting a new one.
    let merged: Taxiway | null = null;
    for (const [hit, ownEnd] of [[snapped.hits[0], 0], [snapped.hits[snapped.hits.length - 1], 1]] as const) {
      if (merged || !hit || hit.kind !== 'end') continue;
      const o = this.data.taxiways.find((x) => x.id === hit.taxiwayId);
      if (!o || o.code !== t.code || o.kind !== t.kind || o.surface !== t.surface || o.pcr !== t.pcr || o.works) continue;
      const add = ownEnd === 0 ? t.points.slice(1) : t.points.slice(0, -1).reverse();
      if (o.points.length + add.length > 60) continue;
      touch(o);
      o.points = hit.index === 1 ? [...o.points, ...add] : [...add.reverse(), ...o.points];
      o.cost += t.cost;
      merged = o;
    }
    if (merged) this.nameIndex--;
    const own = merged ?? t;
    if (!merged) this.data.taxiways.push(t);
    const sections = this.sectionize([own.id], merged ? [] : [t.id], touch);
    const items: Item[] = [...(merged ? [] : [t]), ...sections].map((obj) => ({ type: 'taxiway', obj: structuredClone(obj) }));
    this.refresh();
    const swaps = [...before.values()].map((b) => ({ before: b, after: structuredClone(this.data.taxiways.find((x) => x.id === b.id) as Taxiway) }));
    this.undoStack.push({ items, added: true, cashDelta: -t.cost, swaps });
    this.redoStack.length = 0;
    return { cashDelta: -t.cost };
  }

  private buildRapidExit(cmd: Extract<Command, { type: 'buildRapidExit' }>, ctx: BuildContext, cash: number): BuildResult {
    const r = this.data.runways.find((x) => x.id === cmd.runwayId);
    if (!r) return { code: 'noSuchRunway' };
    if (cmd.distM < 200 || cmd.distM > r.lengthM - 200) return { code: 'exitDistance', args: { min: 200, max: r.lengthM - 200 } };
    const pts = rapidExitPoints(r, cmd.distM, cmd.side, cmd.angleDeg, cmd.landingEnd ?? 'a');
    const t = this.makeTaxiway(pts, cmd.code, 'rapidExit', cmd.surface, cmd.tier, `${this.nextTaxiName()}`, ctx);
    if (!('points' in t)) {
      this.nameIndex--;
      return t;
    }
    return this.placeTaxiways([t], cash);
  }

  private buildParallel(cmd: Extract<Command, { type: 'buildParallelTaxiway' }>, ctx: BuildContext, cash: number): BuildResult {
    const r = this.data.runways.find((x) => x.id === cmd.runwayId);
    if (!r) return { code: 'noSuchRunway' };
    const row = AIRFIELD.codes[cmd.code];
    const minOffset = r.widthM / 2 + r.shoulderM + row.taxiwayWidthM / 2 + 15;
    if (cmd.offsetM < minOffset) return { code: 'parallelTooClose', args: { min: Math.ceil(minOffset) } };
    const connectors = Math.max(1, Math.min(12, Math.floor(cmd.connectors)));
    const d = compassVector(r.headingDeg);
    const sideSign = cmd.side === 'left' ? 1 : -1;
    const n = { x: d.y * sideSign, y: -d.x * sideSign };
    const at = (s: number, off: number): Pt => ({ x: round05(r.x1 + d.x * s + n.x * off), y: round05(r.y1 + d.y * s + n.y * off) });
    const name = this.nextTaxiName();
    const main = this.makeTaxiway([at(0, cmd.offsetM), at(r.lengthM, cmd.offsetM)], cmd.code, 'taxiway', cmd.surface, cmd.tier, name, ctx);
    if (!('points' in main)) {
      this.nameIndex--;
      return main;
    }
    const items: Item[] = [{ type: 'taxiway', obj: main }];
    const edge = r.widthM / 2 + r.shoulderM;
    const inset = Math.min(60, r.lengthM / 4);
    for (let i = 0; i < connectors; i++) {
      const s = connectors === 1 ? r.lengthM / 2 : inset + (i * (r.lengthM - 2 * inset)) / (connectors - 1);
      const c = this.makeTaxiway([at(s, cmd.offsetM), at(s, edge)], cmd.code, 'taxiway', cmd.surface, cmd.tier, `${name}${i + 1}`, ctx);
      if (!('points' in c)) {
        this.nextId -= items.length;
        this.nameIndex--;
        return c;
      }
      items.push({ type: 'taxiway', obj: c });
    }
    return this.placeTaxiways(items.map((it) => it.obj as Taxiway), cash);
  }

  /**
   * Adds new taxiways, charging their summed cost, and splits them and every taxiway they meet into
   * sections at each junction (T71). Undo restores the taxiways the split touched.
   */
  private placeTaxiways(list: Taxiway[], cash: number): BuildResult {
    let cost = 0;
    for (const t of list) cost += t.cost;
    if (cost > cash) return { code: 'insufficientFunds', args: { cost } };
    const before = new Map<number, Taxiway>();
    const touch = (x: Taxiway): void => {
      if (!before.has(x.id)) before.set(x.id, structuredClone(x));
    };
    this.data.taxiways.push(...list);
    const ids = list.map((t) => t.id);
    const sections = this.sectionize(ids, ids, touch);
    const items: Item[] = [...list, ...sections].map((obj) => ({ type: 'taxiway', obj: structuredClone(obj) }));
    this.refresh();
    const swaps = [...before.values()].map((b) => ({ before: b, after: structuredClone(this.data.taxiways.find((x) => x.id === b.id) as Taxiway) }));
    this.undoStack.push({ items, added: true, cashDelta: -cost, swaps });
    this.redoStack.length = 0;
    return { cashDelta: -cost };
  }

  /**
   * Splits the taxiways in `seeds` at every junction with any other taxiway, and every other
   * taxiway at its junctions with a seed (T71). Taxiways that meet no seed stay whole, so older
   * layouts are only split where something new is built. The first section keeps the record and its
   * id; the rest are new records of the same line, pushed to the list and returned. Pre existing
   * records go through `touch` before they change; records in `fresh` were just added.
   */
  private sectionize(seeds: readonly number[], fresh: readonly number[], touch: (t: Taxiway) => void): Taxiway[] {
    const all = this.data.taxiways;
    const seedList = all.filter((t) => seeds.includes(t.id));
    const plans: { t: Taxiway; parts: Pt[][] }[] = [];
    for (const t of all.slice().sort((p, q) => p.id - q.id)) {
      const parts = sectionPolylines(t, seeds.includes(t.id) ? all : seedList);
      if (parts.length > 1) plans.push({ t, parts });
    }
    const added: Taxiway[] = [];
    for (const { t, parts } of plans) {
      if (!fresh.includes(t.id)) touch(t);
      const total = polylineLength(t.points);
      const line = t.line ?? t.id;
      // Later sections get their share of the cost by length; the first keeps the remainder, so the sum never drifts.
      const rest = parts.slice(1).map((pts) => ({ ...structuredClone(t), id: this.nextId++, points: pts, cost: Math.round(total > 0 ? (t.cost * polylineLength(pts)) / total : 0), line }));
      t.cost -= rest.reduce((n, x) => n + x.cost, 0);
      t.points = parts[0];
      t.line = line;
      added.push(...rest);
    }
    all.push(...added);
    return added;
  }

  /**
   * Apron piece from either tool mode (docs/DESIGN_REVISION_2.md section 4). It merges with every apron
   * of the same surface it overlaps or touches; only the new area is paid for.
   */
  private buildApron(cmd: Extract<Command, { type: 'buildApron' }>, ctx: BuildContext, cash: number): BuildResult {
    const poly = cmd.polygon.map((p) => ({ x: round05(p.x), y: round05(p.y) }));
    if (poly.length < 3 || poly.length > 16) return { code: 'apronPoints' };
    const area = polygonArea(poly);
    if (area < 400) return { code: 'apronTooSmall', args: { min: 400 } };
    return this.mergeApron(poly, cmd.surface, cmd.tier, ctx, cash);
  }

  /** Merges a piece into the touching aprons of its surface and charges the new area at the tier's price. */
  private mergeApron(poly: Pt[], surface: Surface, tier: number, ctx: BuildContext, cash: number): BuildResult {
    const problem = checkPolygon(ctx, poly);
    if (problem) return problem;
    const { pcr, factor } = tierOf(surface, tier);
    const unit = SURFACE_SPEC[surface].costPerM2 * factor;
    const { absorbed, shapes, after, cost } = mergePiece(this.data.aprons, poly, surface, unit);
    if (after > MAX_APRON_M2) return { code: 'apronTooLarge' };
    if (cost > cash) return { code: 'insufficientFunds', args: { cost } };
    const oldCost = absorbed.reduce((sum, a) => sum + a.cost, 0);
    const items: Item[] = shapes.map((sh, k) => ({
      type: 'apron',
      obj: {
        id: this.nextId++,
        cost: Math.round((oldCost * apronArea(sh)) / Math.max(1, after) + (cost * apronArea(sh)) / Math.max(1, after)),
        polygon: sh.polygon,
        holes: sh.holes.length > 0 ? sh.holes : undefined,
        surface,
        pcr: Math.max(pcr, ...absorbed.map((a) => a.pcr)),
        condition: 100,
        name: k === 0 && absorbed[0]?.name ? absorbed[0].name : `Apron ${++this.apronNumber}`,
      },
    }));
    const replaced: Item[] = absorbed.map((a) => ({ type: 'apron', obj: a }));
    this.swapItems(replaced, items);
    this.undoStack.push({ items, added: true, cashDelta: -cost, replaced });
    this.redoStack.length = 0;
    return { cashDelta: -cost };
  }

  /**
   * Takes a piece out of the aprons it overlaps, or out of the one given. Built pavement inside the
   * piece stays paved (task T57 D5), and the removed area is refunded at the
   * demolish share of its surface price. Ctrl cut and the remove command both come here.
   */
  private removeApron(polygon: Pt[], id?: number): BuildResult {
    const poly = polygon.map((p) => ({ x: round05(p.x), y: round05(p.y) }));
    if (poly.length < 3 || poly.length > 16) return { code: 'apronPoints' };
    const plan = removePlan(this.data.aprons, poly, keptPavement(this.data.stands, this.data.taxiways), id);
    const replaced: Item[] = [];
    const items: Item[] = [];
    for (const { apron: a, shapes } of plan.pieces) {
      const perM2 = a.cost / Math.max(1, apronArea(a));
      replaced.push({ type: 'apron', obj: a });
      // The largest remainder keeps the id, the others take fresh ids in a fixed order: area, then west, then south.
      const minX = (sh: ApronShape): number => Math.min(...sh.polygon.map((p) => p.x));
      const minY = (sh: ApronShape): number => Math.min(...sh.polygon.map((p) => p.y));
      const ordered = shapes.slice().sort((p, q) => apronArea(q) - apronArea(p) || minX(p) - minX(q) || minY(p) - minY(q));
      ordered.forEach((sh, k) =>
        items.push({
          type: 'apron',
          obj: { ...a, id: k === 0 ? a.id : this.nextId++, cost: Math.round(perM2 * apronArea(sh)), polygon: sh.polygon, holes: sh.holes.length > 0 ? sh.holes : undefined, name: k === 0 ? a.name : `Apron ${++this.apronNumber}` },
        }),
      );
    }
    if (replaced.length === 0) return { code: 'nothingThere' };
    this.swapItems(replaced, items);
    const cashDelta = Math.round(plan.refund);
    this.undoStack.push({ items, added: true, cashDelta, replaced });
    this.redoStack.length = 0;
    return { cashDelta };
  }

  /**
   * Adds a piece to an apron it touches, on that apron's surface (task T57 D6).
   * The piece merges like any apron piece, and only its new area is paid for at the surface price.
   */
  private extendApron(cmd: Extract<Command, { type: 'extendApron' }>, ctx: BuildContext, cash: number, env: BuildEnv): BuildResult {
    const a = this.data.aprons.find((x) => x.id === cmd.apronId);
    if (!a) return { code: 'nothingThere' };
    if (cmd.polygon.length < 3 || cmd.polygon.length > 16) return { code: 'apronPoints' };
    const poly = cmd.polygon.map((p) => ({ x: round05(p.x), y: round05(p.y) }));
    if (!touches(a, { polygon: poly })) return { code: 'apron.extendNotTouching' };
    if (this.onRunway(poly)) return { code: 'onRunway' };
    const building = this.buildingProblem(poly, env);
    if (building) return building;
    // The new area is priced at the apron's own strength tier, with no minimum size.
    const tier = Math.max(0, SURFACE_SPEC[a.surface].pcrTiers.indexOf(a.pcr));
    return this.mergeApron(poly, a.surface, tier, ctx, cash);
  }

  /** True when the polygon overlaps a runway strip, its shoulders included. */
  private onRunway(poly: readonly Pt[]): boolean {
    return this.data.runways.some((r) => overlaps(poly, runwayRect(r)));
  }

  /** The reason a stand or apron may not cover this polygon because of a tower or a terminal, or null. */
  private buildingProblem(poly: readonly Pt[], env: BuildEnv): Problem | null {
    const side = BUSINESS.tower.footprintM;
    if (this.towerList.some((t) => overlaps(poly, towerRect(t.x, t.y, side, t.headingDeg)))) return { code: 'onTower' };
    if (this.depotList.some((d) => overlaps(poly, depotRect(d)))) return { code: 'onDepot' };
    if (this.buildingList.some((b) => overlaps(poly, buildingRect(b)))) return { code: 'onBuilding' };
    if (env.terminals && terminalOverlaps(env.terminals, poly)) return { code: 'onTerminal' };
    return null;
  }

  private surfaceAt(x: number, y: number): Surface | null {
    for (const a of this.data.aprons) if (apronContains(a, x, y)) return a.surface;
    return null;
  }

  /**
   * A row of stands of one size (docs/DESIGN_REVISION_2.md section 3). Spacing is at least the size's
   * width. Each stand takes the command's surface, else the apron under its slot, else the fallback, and
   * must be on the size's list. Its slot box is returned to be paved (task T57 D4).
   */
  private makeStands(
    x: number,
    y: number,
    headingDeg: number,
    count: number,
    spacing: number,
    type: StandType,
    size: StandSize,
    ctx: BuildContext,
    pick: Surface | undefined,
    fallback: Surface,
    env: BuildEnv,
    accepts?: number,
  ): StandRow | Problem {
    const n = Math.floor(count);
    if (n < 1 || n > 30) return { code: 'standCount', args: { max: 30 } };
    const spec = STAND_SIZES[size];
    const d = compassVector(headingDeg);
    const stands: Stand[] = [];
    const boxes: PricedBox[] = [];
    if (spacing < spec.widthM) return { code: 'standSpacing', args: { min: Math.ceil(spec.widthM) } };
    const halfW = spec.widthM / 2;
    let number = this.standNumber;
    const slots = rowSlots(x, y, headingDeg, n, spacing);
    const lanes = chooseTaxiLanes(this.data.taxiways, this.data.stands);
    for (let i = 0; i < n; i++) {
      const { x: sx, y: sy } = slots[i];
      const p = checkStrip(ctx, [{ x: sx, y: sy }, { x: sx + d.x * 2, y: sy + d.y * 2 }], spec.maxSpanM * 0.5);
      if (p) return p;
      const surface: Surface = pick ?? this.surfaceAt(sx, sy) ?? fallback;
      if (!spec.surfaces.includes(surface)) return { code: 'standSurface' };
      for (const s of this.data.stands) {
        if (Math.hypot(s.x - sx, s.y - sy) < STAND_SIZES[s.size].widthM / 2 + halfW - 0.5) return { code: 'standOverlap' };
      }
      for (const s of stands) {
        if (Math.hypot(s.x - sx, s.y - sy) < spec.widthM - 0.5) return { code: 'standOverlap' };
      }
      number++;
      const stand: Stand = {
        id: this.nextId++,
        number: String(number),
        cost: spec.cost[type],
        x: sx,
        y: sy,
        headingDeg: standHeading(headingDeg),
        // Small stands have no jet bridges, so they are never contact stands.
        type: size === 'small' && type === 'contact' ? 'remote' : type,
        size,
        code: sizeCode(size),
        surface,
        pushback: 'auto',
        accepts: accepts ?? defaultAccepts(size),
      };
      // A stand box must clear every taxiway it does not lead into, and those it leads into by its wingtip envelope.
      const lead = standLeadTaxiways(stand, this.data.taxiways, lanes);
      // A size with no rated aircraft has no slot to check, so its stands are refused rather than passed unchecked.
      const slot = standSlot(size);
      if (!slot) return { code: 'stand.taxiwayClearance' };
      const bay = standBox(stand, slot);
      const bayProblem = checkPolygon(ctx, bay);
      if (bayProblem) return bayProblem;
      if (this.onRunway(bay)) return { code: 'onRunway' };
      const building = this.buildingProblem(bay, env);
      if (building) return building;
      if (standTaxiwayClash(bay, lead, this.data.taxiways, AIRFIELD.codes, spec.wingtipClearanceM)) return { code: 'stand.taxiwayClearance' };
      stands.push(stand);
      boxes.push({ polygon: bay, surface });
    }
    this.standNumber = number;
    return { stands, boxes };
  }

  /**
   * Unions each box into the aprons of its surface, merging the ones it touches (task T57 D7).
   * Only the area no apron covers is charged at the surface price. Returns the aprons that replace the
   * current list and that charge, or a problem when a result is too large.
   */
  private paveBoxes(boxes: readonly PricedBox[]): { aprons: Apron[]; charge: number } | Problem {
    const paved = paveAll(this.data.aprons, boxes, (step, sh, k) => {
      const oldCost = step.absorbed.reduce((sum, a) => sum + a.cost, 0);
      return {
        id: this.nextId++,
        cost: Math.round(((oldCost + step.add) * apronArea(sh)) / Math.max(1, step.after)),
        polygon: sh.polygon,
        holes: sh.holes.length > 0 ? sh.holes : undefined,
        surface: step.surface,
        pcr: Math.max(tierOf(step.surface, 0).pcr, ...step.absorbed.map((a) => a.pcr)),
        condition: 100,
        name: k === 0 && step.absorbed[0]?.name ? step.absorbed[0].name : `Apron ${++this.apronNumber}`,
      };
    });
    return paved ?? { code: 'apronTooLarge' };
  }

  /** Places a row of stands with the pavement under them as one operation, charging both. */
  private placeStands(stands: Stand[], boxes: PricedBox[], cash: number): BuildResult {
    const paved = this.paveBoxes(boxes);
    if (isProblem(paved)) return paved;
    const total = stands.reduce((sum, st) => sum + st.cost, 0) + paved.charge;
    if (total > cash) return { code: 'insufficientFunds', args: { cost: total } };
    const existing = new Set<Apron>(this.data.aprons);
    const replaced: Item[] = this.data.aprons.filter((a) => !paved.aprons.includes(a)).map((a) => ({ type: 'apron', obj: a }));
    const created: Item[] = paved.aprons.filter((a) => !existing.has(a)).map((a) => ({ type: 'apron', obj: a }));
    const items: Item[] = [...stands.map((st): Item => ({ type: 'stand', obj: st })), ...created];
    this.swapItems(replaced, items);
    this.undoStack.push({ items, added: true, cashDelta: -total, replaced });
    this.redoStack.length = 0;
    return { cashDelta: -total };
  }

  private buildStands(cmd: Extract<Command, { type: 'buildStands' }>, ctx: BuildContext, cash: number, env: BuildEnv): BuildResult {
    const before = this.standNumber;
    const idBefore = this.nextId;
    const apronBefore = this.apronNumber;
    const row = this.makeStands(cmd.x, cmd.y, cmd.headingDeg, cmd.count, cmd.spacingM, cmd.standType, cmd.size, ctx, cmd.surface, 'concrete', env);
    const r = isProblem(row) ? row : this.placeStands(row.stands, row.boxes, cash);
    if (isProblem(r)) {
      this.standNumber = before;
      this.nextId = idBefore;
      this.apronNumber = apronBefore;
    }
    return r;
  }

  private buildGaBlock(cmd: Extract<Command, { type: 'buildGaBlock' }>, ctx: BuildContext, cash: number, env: BuildEnv): BuildResult {
    const n = Math.floor(cmd.count);
    if (n < 1 || n > 20) return { code: 'standCount', args: { max: 20 } };
    const spacing = STAND_SIZES.small.widthM;
    const d = compassVector(cmd.headingDeg);
    const poly: Pt[] = gaBlockPolygon(cmd.x, cmd.y, cmd.headingDeg, n);
    const idBefore = this.nextId;
    const numBefore = this.standNumber;
    const apronBefore = this.apronNumber;
    const apronProblem = checkPolygon(ctx, poly);
    if (apronProblem) return apronProblem;
    if (this.onRunway(poly)) return { code: 'onRunway' };
    const building = this.buildingProblem(poly, env);
    if (building) return building;
    const block = roundApronPoly(poly);
    // The block and its stands take the command's surface, else the apron under the block, else asphalt.
    const surface: Surface = cmd.surface ?? this.surfaceAt((poly[0].x + poly[2].x) / 2, (poly[0].y + poly[2].y) / 2) ?? 'asphalt';
    const row = this.makeStands(cmd.x + d.x * GA_BLOCK_BACK_M, cmd.y + d.y * GA_BLOCK_BACK_M, cmd.headingDeg, n, spacing, 'remote', 'small', ctx, surface, 'asphalt', env, ACCEPT_GA);
    if (isProblem(row)) {
      this.nextId = idBefore;
      this.standNumber = numBefore;
      return row;
    }
    const r = this.placeStands(row.stands, [{ polygon: block, surface }, ...row.boxes], cash);
    if (isProblem(r)) {
      this.nextId = idBefore;
      this.standNumber = numBefore;
      this.apronNumber = apronBefore;
    }
    return r;
  }

  private demolish(kind: ObjType, id: number): BuildResult {
    const l = this.list(kind);
    const obj = l.find((o) => o.id === id);
    if (!obj) return { code: 'nothingThere' };
    const refund = Math.round((obj as unknown as { cost: number }).cost * REFUND_SHARE);
    const items: Item[] = [{ type: kind, obj: obj as Item['obj'] }];
    // Stands lose their apron with it only if the player demolishes them too.
    this.removeItems(items);
    return this.record(items, false, refund);
  }

  /**
   * Builds a free standing ATC tower centred on the point, at a level from 1 to 5, paying the build
   * cost plus one upgrade per level above 1 (task T40 section 1).
   */
  private buildTower(cmd: Extract<Command, { type: 'buildTower' }>, ctx: BuildContext, cash: number): BuildResult {
    const levels = BUSINESS.tower.levels;
    const level = Math.floor(cmd.level);
    if (!Number.isInteger(cmd.level) || level < 1 || level > levels.length) return { code: 'towerLevel', args: { max: levels.length } };
    const side = BUSINESS.tower.footprintM;
    const headingDeg = wholeHeading(cmd.headingDeg ?? 0);
    const poly = towerRect(round05(cmd.x), round05(cmd.y), side, headingDeg);
    const landProblem = checkPolygon(ctx, poly);
    if (landProblem) return landProblem;
    if (towerBlocked(this.data, poly)) return { code: 'towerOnPavement' };
    for (const t of this.towerList) if (towersOverlap(poly, towerRect(t.x, t.y, side, t.headingDeg))) return { code: 'towerOverlap' };
    const cost = towerBuildCost(level);
    const tower: Tower = { id: this.nextId++, cost, x: round05(cmd.x), y: round05(cmd.y), level, headingDeg };
    return this.place([{ type: 'tower', obj: tower }], cash);
  }

  /**
   * Raises a tower by one level for the upgrade cost. The change is recorded as a tower swap, so undo
   * and redo move the level back and forth and give the money back exactly once.
   */
  private upgradeTower(id: number, cash: number): BuildResult {
    const t = this.towerList.find((x) => x.id === id);
    if (!t) return { code: 'nothingThere' };
    const levels = BUSINESS.tower.levels;
    if (t.level >= levels.length) return { code: 'towerMaxLevel' };
    const price = BUSINESS.tower.upgradeCost;
    if (price > cash) return { code: 'insufficientFunds', args: { cost: price } };
    const before: Tower = { ...t };
    t.level++;
    t.cost += price;
    this.towersVersion++;
    this.undoStack.push({ items: [], added: true, cashDelta: -price, towerSwaps: [{ id, before, after: { ...t } }] });
    this.redoStack.length = 0;
    return { cashDelta: -price };
  }

  /**
   * Builds a service road along the points (T60, D17). Ends within the snap reach of a depot exit, a stand
   * connection point, a road strip end or another road end snap onto it. Roads may cross taxiways, where
   * vehicles give way, but never a runway, a tower or a depot. Priced as asphalt of the road width.
   */
  private buildRoad(raw: readonly Pt[], ctx: BuildContext, cash: number, env: BuildEnv): BuildResult {
    if (raw.length < 2 || raw.length > 60) return { code: 'roadPoints' };
    const pts = raw.map((p) => ({ x: round05(p.x), y: round05(p.y) }));
    const snaps = roadSnapPoints(this.data);
    for (const k of [0, pts.length - 1]) {
      let best = GROUND.road.snapM * GROUND.road.snapM;
      for (const q of snaps) {
        const d = (q.x - pts[k].x) ** 2 + (q.y - pts[k].y) ** 2;
        if (d < best) {
          best = d;
          pts[k] = { x: q.x, y: q.y };
        }
      }
    }
    for (let i = 1; i < pts.length; i++) {
      if (Math.sqrt((pts[i].x - pts[i - 1].x) ** 2 + (pts[i].y - pts[i - 1].y) ** 2) < GROUND.road.minSegmentM) return { code: 'roadShort', args: { min: GROUND.road.minSegmentM } };
    }
    const land = checkStrip(ctx, pts, GROUND.road.widthM);
    if (land) return land;
    const half = GROUND.road.widthM / 2;
    for (let i = 1; i < pts.length; i++) {
      const strip = segmentRect(pts[i - 1], pts[i], half);
      if (this.onRunway(strip)) return { code: 'roadOnRunway' };
      const building = this.buildingProblem(strip, env);
      if (building) return building;
    }
    const cost = Math.round(polylineLength(pts) * GROUND.road.widthM * SURFACE_SPEC[GROUND.road.surface].costPerM2);
    return this.place([{ type: 'road', obj: { id: this.nextId++, cost, points: pts } }], cash);
  }

  /** Builds a ground handling depot centred on the point with its door side facing the heading, any whole degree (T60, D18). */
  private buildDepot(cmd: Extract<Command, { type: 'buildDepot' }>, ctx: BuildContext, cash: number, env: BuildEnv): BuildResult {
    const headingDeg = wholeHeading(cmd.headingDeg);
    const d: Depot = { id: 0, cost: GROUND.depot.cost, x: round05(cmd.x), y: round05(cmd.y), headingDeg };
    const poly = depotRect(d);
    const land = checkPolygon(ctx, poly);
    if (land) return land;
    if (towerBlocked(this.data, poly)) return { code: 'depotOnPavement' };
    if (this.towerList.some((t) => towersOverlap(poly, towerRect(t.x, t.y, BUSINESS.tower.footprintM, t.headingDeg)))) return { code: 'onTower' };
    if (this.depotList.some((o) => towersOverlap(poly, depotRect(o)))) return { code: 'onDepot' };
    if (this.buildingList.some((o) => overlaps(poly, buildingRect(o)))) return { code: 'onBuilding' };
    if (env.terminals && terminalOverlaps(env.terminals, poly)) return { code: 'onTerminal' };
    d.id = this.nextId++;
    return this.place([{ type: 'depot', obj: d }], cash);
  }

  /** Builds a supporting building of T65 with its door side facing the heading, any whole degree, under the depot's placement rules. */
  private buildBuilding(cmd: Extract<Command, { type: 'buildBuilding' }>, ctx: BuildContext, cash: number, env: BuildEnv): BuildResult {
    if (!BUILDING_KINDS.includes(cmd.kind)) return { code: 'nothingThere' };
    const headingDeg = wholeHeading(cmd.headingDeg);
    const b: Building = { id: 0, cost: GROUND.buildings[cmd.kind].cost, kind: cmd.kind, x: round05(cmd.x), y: round05(cmd.y), headingDeg };
    if (cmd.kind === 'fire') b.fireVehicles = 0;
    const poly = buildingRect(b);
    const land = checkPolygon(ctx, poly);
    if (land) return land;
    if (towerBlocked(this.data, poly)) return { code: 'depotOnPavement' };
    if (this.towerList.some((t) => overlaps(poly, towerRect(t.x, t.y, BUSINESS.tower.footprintM, t.headingDeg)))) return { code: 'onTower' };
    if (this.depotList.some((o) => overlaps(poly, depotRect(o)))) return { code: 'onDepot' };
    if (this.buildingList.some((o) => overlaps(poly, buildingRect(o)))) return { code: 'onBuilding' };
    if (env.terminals && terminalOverlaps(env.terminals, poly)) return { code: 'onTerminal' };
    b.id = this.nextId++;
    return this.place([{ type: 'building', obj: b }], cash);
  }

  /** One fire vehicle for a fire station, up to the data maximum. Bought like ground vehicles, so undo leaves it. */
  private buyFireVehicle(id: number, cash: number): BuildResult {
    const b = this.buildingList.find((x) => x.id === id && x.kind === 'fire');
    if (!b) return { code: 'nothingThere' };
    if ((b.fireVehicles ?? 0) >= GROUND.fire.maxVehicles) return { code: 'fireFull', args: { max: GROUND.fire.maxVehicles } };
    const price = GROUND.fire.vehicleCost;
    if (price > cash) return { code: 'insufficientFunds', args: { cost: price } };
    b.fireVehicles = (b.fireVehicles ?? 0) + 1;
    b.cost += price;
    this.groundVersion++;
    return { cashDelta: -price };
  }

  /**
   * Sets the road connection points of the baggage bays (T78). They are derived from the terminals, so they are never
   * saved; a change counts as a ground change, so the road net and the road tool's snap points follow.
   */
  setBayAnchors(list: BayAnchor[]): void {
    const old = this.data.bayAnchors ?? [];
    if (old.length === list.length && old.every((a, i) => a.bay === list[i].bay && a.x === list[i].x && a.y === list[i].y)) return;
    this.data.bayAnchors = list;
    this.groundVersion++;
  }

  /** Removes a tower and refunds a share of everything the player spent on it, as the other demolitions do. */
  private demolishTower(id: number): BuildResult {
    return this.demolish('tower', id);
  }

  private setTaxiwayProps(cmd: Extract<Command, { type: 'setTaxiwayProps' }>): BuildResult {
    const t = this.data.taxiways.find((x) => x.id === cmd.id);
    if (!t) return { code: 'nothingThere' };
    if (cmd.oneWay !== undefined) t.oneWay = cmd.oneWay;
    if (cmd.preferred !== undefined) t.preferred = cmd.preferred === 0 ? 0 : cmd.preferred > 0 ? 1 : -1;
    if (cmd.closed !== undefined) t.closed = cmd.closed;
    if (cmd.userMaxCode !== undefined) t.userMaxCode = cmd.userMaxCode;
    if (cmd.speedKmh !== undefined) t.speedKmh = Math.max(5, Math.min(80, Math.round(cmd.speedKmh)));
    this.refresh();
    return { cashDelta: 0 };
  }

  /**
   * Starts surface works on a taxiway: the cash change is booked now, the taxiway closes, and the new
   * surface takes effect when the works finish (docs/DESIGN_REVISION_2.md section 2.5).
   */
  private startWorks(t: Taxiway, surface: Surface, tier: number, cash: number, env: BuildEnv, extraCost = 0): BuildResult {
    if (t.works) return { code: 'worksRunning' };
    if (!surfaceAllowsCode(surface, t.code)) return { code: 'surfaceCode', args: { code: t.code } };
    const { pcr, factor } = tierOf(surface, tier);
    if (surface === t.surface && pcr === t.pcr) return extraCost > cash ? { code: 'insufficientFunds', args: { cost: extraCost } } : { cashDelta: -extraCost };
    const change = surfaceChange(t, surface, tier);
    if (!change.upgrade) {
      const blocked = excludedType(t.code, surface, env.assignedTypes);
      if (blocked) return { code: 'surfaceExcludesType', args: { type: blocked } };
    }
    const net = change.cashDelta - extraCost;
    if (-net > cash) return { code: 'insufficientFunds', args: { cost: -net } };
    const area = taxiwayArea(t, surface);
    t.works = { surface, pcr, cost: Math.round(area * SURFACE_SPEC[surface].costPerM2 * factor), doneTick: env.tick + (env.instant ? 0 : worksTicks(change.days)) };
    this.refresh();
    return { cashDelta: net };
  }

  /** Finishes the works that are due. Called once per tick; cheap when nothing is under works. */
  /** Finishes due works. Returns true when a stand upgrade finished, so the sim reruns stand assignment. */
  update(tick: number): boolean {
    let done = false;
    let standsReopened = false;
    for (const t of this.data.taxiways) {
      const w = t.works;
      if (!w || w.doneTick > tick) continue;
      t.surface = w.surface;
      t.pcr = w.pcr;
      t.cost = w.cost;
      t.condition = 100;
      delete t.works;
      done = true;
    }
    for (const r of this.data.runways) {
      if (!r.works || r.works.doneTick > tick) continue;
      delete r.works;
      done = true;
    }
    for (const s of this.data.stands) {
      const w = s.upgradeWorks;
      if (!w || w.doneTick > tick) continue;
      s.upgrades = (s.upgrades ?? 0) | STAND_UPGRADE[w.upgrade];
      delete s.upgradeWorks;
      done = true;
      standsReopened = true;
    }
    if (done) this.refresh();
    return standsReopened;
  }

  /**
   * Closes a runway for the works an edit needs (docs/GAME_DESIGN.md section 6, runway tool). `before`
   * is the runway as it was, so the days match what the inspector showed. Works already under way run on.
   */
  private closeForWorks(r: Runway, before: Runway, edit: RunwayEdit, env: BuildEnv): void {
    const days = runwayWorksDays(before, edit);
    if (days <= 0 || env.instant) return;
    const done = env.tick + worksTicks(days);
    r.works = { doneTick: Math.max(r.works?.doneTick ?? 0, done) };
  }

  private resurface(cmd: Extract<Command, { type: 'resurface' }>, cash: number, env: BuildEnv): BuildResult {
    if (cmd.kind === 'taxiway') {
      const t = this.data.taxiways.find((x) => x.id === cmd.id);
      if (!t) return { code: 'nothingThere' };
      const r = this.startWorks(t, cmd.surface, cmd.tier, cash, env);
      if (!isProblem(r)) this.clearUndo();
      return r;
    }
    const obj = cmd.kind === 'runway' ? this.data.runways.find((x) => x.id === cmd.id) : this.data.aprons.find((x) => x.id === cmd.id);
    if (!obj) return { code: 'nothingThere' };
    if (cmd.kind === 'runway' && (obj as Runway).approach !== 'visual' && !isPaved(cmd.surface)) return { code: 'approachNeedsPaved' };
    const { pcr } = tierOf(cmd.surface, cmd.tier);
    const area = cmd.kind === 'runway' ? (obj as Runway).lengthM * ((obj as Runway).widthM + 2 * (obj as Runway).shoulderM) : polygonArea((obj as Apron).polygon);
    const cost = resurfaceCost(area, cmd.surface, cmd.tier);
    if (cost > cash) return { code: 'insufficientFunds', args: { cost } };
    const o = obj as Runway | Apron;
    if (cmd.kind === 'runway') this.closeForWorks(o as Runway, { ...(o as Runway) }, { surface: cmd.surface }, env);
    o.surface = cmd.surface;
    o.pcr = pcr;
    o.condition = 100;
    this.clearUndo();
    this.refresh();
    return { cashDelta: -cost };
  }

  /**
   * Changes a taxiway's class (width) now and its surface or strength through works. Wider costs the
   * difference, narrower refunds a share. A code that the current surface does not allow needs a
   * surface change in the same command (docs/DESIGN_REVISION_2.md section 2.5).
   */
  private reclassTaxiway(cmd: Extract<Command, { type: 'reclassTaxiway' }>, ctx: BuildContext, cash: number, env: BuildEnv): BuildResult {
    const t = this.data.taxiways.find((x) => x.id === cmd.id);
    if (!t) return { code: 'nothingThere' };
    if (!surfaceAllowsCode(cmd.surface, cmd.code)) return { code: 'surfaceCode', args: { code: cmd.code } };
    const width = AIRFIELD.codes[cmd.code].taxiwayWidthM;
    if (width > t.widthM) {
      const problem = checkStrip(ctx, t.points, width);
      if (problem) return problem;
    }
    const oldUnit = SURFACE_SPEC[t.surface].costPerM2 * tierOf(t.surface, Math.max(0, SURFACE_SPEC[t.surface].pcrTiers.indexOf(t.pcr))).factor;
    const delta = polylineLength(t.points) * (width - t.widthM) * oldUnit;
    const widthCost = Math.round(delta > 0 ? delta : delta * SURFACE_SPEC[t.surface].refundShare);
    const before = { code: t.code, widthM: t.widthM, userMaxCode: t.userMaxCode, cost: t.cost };
    t.code = cmd.code;
    t.widthM = width;
    t.userMaxCode = cmd.code;
    t.cost = Math.max(0, t.cost + Math.round(Math.max(0, delta)));
    const r = this.startWorks(t, cmd.surface, cmd.tier, cash, env, widthCost);
    if (isProblem(r)) {
      Object.assign(t, before);
      return r;
    }
    this.clearUndo();
    if (!t.works) this.refresh();
    return r;
  }

  /**
   * Moves a holding position further out along its taxiway, or back to the default. The taxiway keeps
   * the setting, so undo, redo and saves restore it with the taxiway.
   */
  private moveHolding(cmd: Extract<Command, { type: 'moveHolding' }>): BuildResult {
    const t = this.data.taxiways.find((x) => x.id === cmd.taxiwayId);
    const r = this.data.runways.find((x) => x.id === cmd.runwayId);
    if (!t || !r) return { code: 'nothingThere' };
    const min = AIRFIELD.holdingDistanceM[r.approach];
    const d = Math.round(cmd.distM);
    if (d < min) return { code: 'holdTooClose', args: { min } };
    if (d > min + MAX_HOLD_EXTRA_M) return { code: 'holdTooFar', args: { max: min + MAX_HOLD_EXTRA_M } };
    const side = cmd.side === 1 ? 1 : -1;
    const before = structuredClone(t);
    const cand = structuredClone(t);
    const list = (cand.holds ?? []).filter((h) => !(h.runwayId === r.id && h.side === side));
    if (d > min) list.push({ runwayId: r.id, side, distM: d });
    list.sort((p, q) => p.runwayId - q.runwayId || p.side - q.side);
    if (list.length > 0) cand.holds = list;
    else delete cand.holds;
    const probe: AirfieldPayload = {
      ...this.data,
      runways: this.data.runways.map((x) => ({ ...x })),
      taxiways: this.data.taxiways.map((x) => (x.id === t.id ? cand : structuredClone(x))),
      holding: [],
      entries: [],
    };
    deriveNetwork(probe);
    const placed = probe.holding.some((h) => h.runwayId === r.id && h.taxiwayId === t.id && h.side === side && Math.abs(h.distM - d) <= 2);
    if (!placed) return { code: 'holdBeyondTaxiway' };
    if (cand.holds) t.holds = cand.holds;
    else delete t.holds;
    this.refresh();
    this.undoStack.push({ items: [], added: true, cashDelta: 0, swaps: [{ before, after: structuredClone(t) }] });
    this.redoStack.length = 0;
    return { cashDelta: 0 };
  }

  /**
   * Builds or removes a runway end turn pad (docs/GAME_DESIGN.md section 6, prefab pieces). Building it
   * is a runway edit: the runway closes while the pad is laid.
   */
  private turnPad(cmd: Extract<Command, { type: 'turnPad' }>, ctx: BuildContext, cash: number, env: BuildEnv): BuildResult {
    const r = this.data.runways.find((x) => x.id === cmd.runwayId);
    if (!r) return { code: 'nothingThere' };
    const end = cmd.end === 'b' ? 'b' : 'a';
    const value = padValue(r);
    const current = r.pads?.[end];
    if (cmd.side === null) {
      if (!current) return { code: 'nothingThere' };
      const pads = { ...r.pads };
      delete pads[end];
      if (pads.a || pads.b) r.pads = pads;
      else delete r.pads;
      r.cost = Math.max(0, r.cost - value);
      this.clearUndo();
      this.refresh();
      return { cashDelta: Math.round(value * REFUND_SHARE) };
    }
    const side = cmd.side === 'right' ? 'right' : 'left';
    if (current === side) return { code: 'padExists' };
    const problem = checkPolygon(ctx, padPolygon(r, end, side));
    if (problem) return problem;
    // Moving a pad to the other side pays for the new one and refunds a share of the old.
    const cost = value - (current ? Math.round(value * REFUND_SHARE) : 0);
    if (cost > cash) return { code: 'insufficientFunds', args: { cost } };
    this.closeForWorks(r, { ...r }, { areaM2: padArea(r) }, env);
    r.pads = { ...r.pads, [end]: side };
    if (!current) r.cost += value;
    this.clearUndo();
    this.refresh();
    return { cashDelta: -cost };
  }

  /**
   * Extends or shortens a runway at one end. The new section joins the old one, so it stays a single
   * runway. Shortening is refused while a taxiway or exit still uses the part that would go.
   */
  private resizeRunway(cmd: Extract<Command, { type: 'resizeRunway' }>, ctx: BuildContext, cash: number, env: BuildEnv): BuildResult {
    const r = this.data.runways.find((x) => x.id === cmd.id);
    if (!r) return { code: 'nothingThere' };
    const before = { ...r };
    const delta = Math.round(cmd.deltaM / 5) * 5;
    const newLen = r.lengthM + delta;
    if (delta === 0 || newLen < MIN_RUNWAY_M || newLen > MAX_RUNWAY_M) return { code: 'runwayLength', args: { min: MIN_RUNWAY_M, max: MAX_RUNWAY_M } };
    const d = compassVector(r.headingDeg);
    const fullW = r.widthM + 2 * r.shoulderM;
    const unit = runwayUnitCost(r);
    if (delta > 0) {
      const from = cmd.end === 'b' ? { x: r.x2, y: r.y2 } : { x: r.x1, y: r.y1 };
      const sign = cmd.end === 'b' ? 1 : -1;
      const to = { x: round05(from.x + d.x * delta * sign), y: round05(from.y + d.y * delta * sign) };
      const problem = checkStrip(ctx, [from, to], fullW);
      if (problem) return problem;
      for (const o of this.data.runways) {
        if (o.id !== r.id && segSegDist(from.x, from.y, to.x, to.y, o.x1, o.y1, o.x2, o.y2) < MIN_RUNWAY_SEP_M) return { code: 'runwayTooClose', args: { min: MIN_RUNWAY_SEP_M } };
      }
      const cost = Math.round(delta * fullW * unit) + stripGradingCost(ctx, [from, to], fullW);
      if (cost > cash) return { code: 'insufficientFunds', args: { cost } };
      if (cmd.end === 'b') {
        r.x2 = to.x;
        r.y2 = to.y;
      } else {
        r.x1 = to.x;
        r.y1 = to.y;
      }
      r.lengthM = newLen;
      r.cost += cost;
      this.closeForWorks(r, before, { lengthDeltaM: delta }, env);
      this.clearUndo();
      this.refresh();
      return { cashDelta: -cost };
    }
    // Shorten: nothing may be attached to the part that is removed.
    const cut = -delta;
    const edge = r.widthM / 2 + r.shoulderM + 8;
    const touches = (x: number, y: number): boolean => {
      const f = runwayFrame(r, x, y);
      if (Math.abs(f.lateral) > edge) return false;
      return cmd.end === 'b' ? f.s > newLen - 5 && f.s <= r.lengthM + 5 : f.s < cut + 5 && f.s >= -5;
    };
    for (const t of this.data.taxiways) {
      if (t.points.some((p) => touches(p.x, p.y))) return { code: 'runwayInUse' };
    }
    const refund = Math.round(cut * fullW * unit * REFUND_SHARE);
    if (cmd.end === 'b') {
      r.x2 = round05(r.x2 - d.x * cut);
      r.y2 = round05(r.y2 - d.y * cut);
    } else {
      r.x1 = round05(r.x1 + d.x * cut);
      r.y1 = round05(r.y1 + d.y * cut);
    }
    r.lengthM = newLen;
    r.cost = Math.max(0, r.cost - Math.round(cut * fullW * unit));
    this.closeForWorks(r, before, { lengthDeltaM: delta }, env);
    this.clearUndo();
    this.refresh();
    return { cashDelta: refund };
  }

  /**
   * Changes the class (width and shoulders) and the approach category of a runway. Connectors that end
   * at the old pavement edge follow the new edge. Strength is changed through resurfacing.
   */
  private reclassRunway(cmd: Extract<Command, { type: 'reclassRunway' }>, ctx: BuildContext, cash: number, env: BuildEnv): BuildResult {
    const r = this.data.runways.find((x) => x.id === cmd.id);
    if (!r) return { code: 'nothingThere' };
    const before = { ...r };
    const paved = isPaved(r.surface);
    if (!paved && cmd.approach !== 'visual') return { code: 'approachNeedsPaved' };
    const row = AIRFIELD.codes[cmd.code];
    const newW = row.runwayWidthM;
    const newSh = paved ? row.runwayShoulderM : 0;
    const oldFull = r.widthM + 2 * r.shoulderM;
    const newFull = newW + 2 * newSh;
    if (newFull > oldFull) {
      const problem = checkStrip(ctx, [{ x: r.x1, y: r.y1 }, { x: r.x2, y: r.y2 }], newFull);
      if (problem) return problem;
    }
    const areaCost = (newFull - oldFull) * r.lengthM * runwayUnitCost(r);
    const net = runwayReclassNet(r, cmd.code, cmd.approach);
    if (net > cash) return { code: 'insufficientFunds', args: { cost: net } };
    // Connectors that meet the pavement edge move with it.
    const oldEdge = r.widthM / 2 + r.shoulderM;
    const newEdge = newW / 2 + newSh;
    const d = compassVector(r.headingDeg);
    for (const t of this.data.taxiways) {
      for (const endIdx of [0, t.points.length - 1]) {
        const e = t.points[endIdx];
        const nb = t.points[endIdx === 0 ? 1 : t.points.length - 2];
        const f = runwayFrame(r, e.x, e.y);
        if (f.s < -5 || f.s > r.lengthM + 5 || Math.abs(Math.abs(f.lateral) - oldEdge) > 6) continue;
        const l = Math.hypot(e.x - nb.x, e.y - nb.y) || 1;
        const ux = (e.x - nb.x) / l;
        const uy = (e.y - nb.y) / l;
        const rate = ux * d.y + uy * -d.x;
        if (Math.abs(rate) < 0.2) continue;
        const tt = (Math.sign(f.lateral) * newEdge - f.lateral) / rate;
        if (Math.abs(tt) > 80) continue;
        const moved = { x: round05(e.x + ux * tt), y: round05(e.y + uy * tt) };
        const other = t.points[endIdx === 0 ? 1 : t.points.length - 2];
        if (Math.hypot(moved.x - other.x, moved.y - other.y) < 8) continue;
        t.points[endIdx] = moved;
      }
    }
    r.code = cmd.code;
    r.widthM = newW;
    r.shoulderM = newSh;
    r.approach = cmd.approach;
    r.cost = Math.max(0, r.cost + Math.round(areaCost > 0 ? areaCost : 0));
    this.closeForWorks(r, before, { code: cmd.code, approach: cmd.approach }, env);
    this.clearUndo();
    this.refresh();
    return { cashDelta: -net };
  }

  /**
   * Edits a taxiway: extend from an end with more points, trim an end back to a point, or cut a
   * section out of the middle, which leaves two taxiways.
   */
  private editTaxiway(cmd: Extract<Command, { type: 'editTaxiway' }>, ctx: BuildContext, cash: number): BuildResult {
    const t = this.data.taxiways.find((x) => x.id === cmd.id);
    if (!t) return { code: 'nothingThere' };
    const lenOf = (pts: Pt[]): number => {
      let l = 0;
      for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      return l;
    };
    const unit = SURFACE_SPEC[t.surface].costPerM2 * (SURFACE_DATA.tierCostFactor[Math.max(0, SURFACE_SPEC[t.surface].pcrTiers.indexOf(t.pcr))] ?? 1);
    if (cmd.op === 'extend') {
      const add = (cmd.points ?? []).map((p) => ({ x: round05(p.x), y: round05(p.y) }));
      if (add.length === 0) return { code: 'taxiwayPoints' };
      const base = cmd.end === 'start' ? t.points[0] : t.points[t.points.length - 1];
      const chain = [base, ...add];
      for (let i = 1; i < chain.length; i++) if (Math.hypot(chain[i].x - chain[i - 1].x, chain[i].y - chain[i - 1].y) < 8) return { code: 'segmentTooShort', args: { min: 8 } };
      const next = cmd.end === 'start' ? [...add.slice().reverse(), ...t.points] : [...t.points, ...add];
      if (next.length > 60 || lenOf(next) > 8000) return { code: 'taxiwayTooLong', args: { max: 8000 } };
      const problem = checkStrip(ctx, chain, t.widthM);
      if (problem) return problem;
      const cost = Math.round(lenOf(chain) * t.widthM * unit) + stripGradingCost(ctx, chain, t.widthM);
      if (cost > cash) return { code: 'insufficientFunds', args: { cost } };
      t.points = next;
      t.cost += cost;
      this.sectionize([t.id], [t.id], () => undefined);
      this.clearUndo();
      this.refresh();
      return { cashDelta: -cost };
    }
    // Trim and cut work on the arc length of the point nearest the click.
    const arcOf = (p: Pt | undefined): number | null => {
      if (!p) return null;
      let best = Infinity;
      let at = 0;
      let run = 0;
      const c = { x: 0, y: 0, t: 0 };
      for (let i = 1; i < t.points.length; i++) {
        const a = t.points[i - 1];
        const b = t.points[i];
        closestOnSegment(p.x, p.y, a.x, a.y, b.x, b.y, c);
        const dd = Math.hypot(p.x - c.x, p.y - c.y);
        const sl = Math.hypot(b.x - a.x, b.y - a.y);
        if (dd < best) {
          best = dd;
          at = run + sl * c.t;
        }
        run += sl;
      }
      return best < 40 ? at : null;
    };
    const split = (s: number): { before: Pt[]; after: Pt[] } => {
      const before: Pt[] = [t.points[0]];
      const after: Pt[] = [];
      let run = 0;
      let done = false;
      for (let i = 1; i < t.points.length; i++) {
        const a = t.points[i - 1];
        const b = t.points[i];
        const sl = Math.hypot(b.x - a.x, b.y - a.y);
        if (!done && s <= run + sl) {
          const k = sl > 0 ? (s - run) / sl : 0;
          const m = { x: round05(a.x + (b.x - a.x) * k), y: round05(a.y + (b.y - a.y) * k) };
          before.push(m);
          after.push(m, b);
          done = true;
        } else if (!done) before.push(b);
        else after.push(b);
        run += sl;
      }
      return { before, after };
    };
    const total = lenOf(t.points);
    const s1 = arcOf(cmd.at);
    if (s1 === null) return { code: 'nothingThere' };
    const perM = total > 0 ? t.cost / total : 0;
    const MIN_PART = 8;
    if (cmd.op === 'trim') {
      const { before, after } = split(s1);
      const keep = cmd.end === 'start' ? after : before;
      if (lenOf(keep) < MIN_PART) return { code: 'segmentTooShort', args: { min: MIN_PART } };
      const removed = total - lenOf(keep);
      t.points = keep;
      t.cost = Math.max(0, Math.round(t.cost - perM * removed));
      this.clearUndo();
      this.refresh();
      return { cashDelta: Math.round(perM * removed * REFUND_SHARE) };
    }
    const s2 = arcOf(cmd.at2);
    if (s2 === null) return { code: 'nothingThere' };
    const lo = Math.min(s1, s2);
    const hi = Math.max(s1, s2);
    if (hi - lo < 4) return { code: 'segmentTooShort', args: { min: 4 } };
    const first = split(lo).before;
    const last = split(hi).after;
    const keepFirst = lenOf(first) >= MIN_PART;
    const keepLast = lenOf(last) >= MIN_PART;
    if (!keepFirst && !keepLast) return { code: 'segmentTooShort', args: { min: MIN_PART } };
    const kept = (keepFirst ? lenOf(first) : 0) + (keepLast ? lenOf(last) : 0);
    const refund = Math.round(perM * (total - kept) * REFUND_SHARE);
    if (keepFirst && keepLast) {
      const second: Taxiway = { ...t, id: this.nextId++, points: last, cost: Math.round(perM * lenOf(last)), name: this.nextTaxiName() };
      t.points = first;
      t.cost = Math.round(perM * lenOf(first));
      this.data.taxiways.push(second);
    } else {
      t.points = keepFirst ? first : last;
      t.cost = Math.round(perM * kept);
    }
    this.clearUndo();
    this.refresh();
    return { cashDelta: refund };
  }

  /**
   * Line demolish of a service road (DEM2): removes the stretch between the points of the road nearest the two
   * ends of the stroke. What is left on each side stays as its own road if it is at least the minimum segment long.
   * The refund is the usual share of the removed length's part of the road's cost, and undo puts the road back whole.
   */
  private cutRoad(cmd: Extract<Command, { type: 'cutRoad' }>): BuildResult {
    const road = this.roadList.find((x) => x.id === cmd.id);
    if (!road) return { code: 'nothingThere' };
    const reach = GROUND.road.widthM * 2;
    const s1 = arcLengthAt(road.points, cmd.at, reach);
    const s2 = arcLengthAt(road.points, cmd.at2, reach);
    if (s1 === null || s2 === null) return { code: 'nothingThere' };
    if (Math.abs(s2 - s1) < 1) return { code: 'segmentTooShort', args: { min: 1 } };
    const total = polylineLength(road.points);
    const cut = cutPolyline(road.points, s1, s2, GROUND.road.minSegmentM);
    const perM = total > 0 ? road.cost / total : 0;
    const pieces: Item[] = [];
    for (const part of [cut.first, cut.last]) {
      if (part) pieces.push({ type: 'road', obj: { id: this.nextId++, cost: Math.round(perM * polylineLength(part)), points: part } });
    }
    const refund = Math.round(perM * cut.removedM * REFUND_SHARE);
    const replaced: Item[] = [{ type: 'road', obj: road }];
    this.swapItems(replaced, pieces);
    this.undoStack.push({ items: pieces, added: true, cashDelta: refund, replaced });
    this.redoStack.length = 0;
    return { cashDelta: refund };
  }

  /** Puts copies of the given taxiway states in place of the taxiways with the same ids. */
  private applySwaps(states: readonly Taxiway[]): void {
    for (const st of states) {
      const i = this.data.taxiways.findIndex((x) => x.id === st.id);
      if (i >= 0) this.data.taxiways[i] = structuredClone(st);
    }
  }

  /** Puts the given tower states in place of the towers with the same ids. */
  private applyTowerSwaps(states: readonly Tower[]): void {
    for (const st of states) {
      const i = this.towerList.findIndex((x) => x.id === st.id);
      if (i >= 0) this.towerList[i] = { ...st };
    }
    this.towersVersion++;
  }

  private undo(cash: number): BuildResult {
    const op = this.undoStack[this.undoStack.length - 1];
    if (!op) return { code: 'nothingToUndo' };
    // Undoing an addition refunds it. Undoing a demolition re-adds it and takes the refund back.
    if (-op.cashDelta < 0 && cash < op.cashDelta) return { code: 'insufficientFunds', args: { cost: op.cashDelta } };
    // An upgrade changes a tower in place and has no items, so it only swaps the level back.
    if (op.items.length === 0 && op.towerSwaps) {
      this.undoStack.pop();
      this.applyTowerSwaps(op.towerSwaps.map((w) => w.before));
      this.redoStack.push(op);
      return { cashDelta: -op.cashDelta };
    }
    this.undoStack.pop();
    if (op.swaps) this.applySwaps(op.swaps.map((w) => w.before));
    const remove = op.added ? op.items : [];
    const add = [...(op.added ? [] : op.items), ...(op.replaced ?? [])];
    this.swapItems(remove, add);
    if (op.swaps && op.swaps.length > 0 && remove.length === 0 && add.length === 0) this.refresh();
    this.redoStack.push(op);
    return { cashDelta: -op.cashDelta };
  }

  private redo(cash: number): BuildResult {
    const op = this.redoStack[this.redoStack.length - 1];
    if (!op) return { code: 'nothingToRedo' };
    if (op.cashDelta < 0 && cash < -op.cashDelta) return { code: 'insufficientFunds', args: { cost: -op.cashDelta } };
    if (op.items.length === 0 && op.towerSwaps) {
      this.redoStack.pop();
      this.applyTowerSwaps(op.towerSwaps.map((w) => w.after));
      this.undoStack.push(op);
      return { cashDelta: op.cashDelta };
    }
    this.redoStack.pop();
    if (op.swaps) this.applySwaps(op.swaps.map((w) => w.after));
    const remove = [...(op.replaced ?? []), ...(op.added ? [] : op.items)];
    const add = op.added ? op.items : [];
    this.swapItems(remove, add);
    if (op.swaps && op.swaps.length > 0 && remove.length === 0 && add.length === 0) this.refresh();
    this.undoStack.push(op);
    return { cashDelta: op.cashDelta };
  }

  /** Everything needed to rebuild the airfield. Undo history is not saved. */
  saveState(): unknown {
    const d = this.data;
    return { runways: d.runways, taxiways: d.taxiways, aprons: d.aprons, stands: d.stands, towers: this.towerList, roads: this.roadList, depots: this.depotList, buildings: this.buildingList, nextId: this.nextId, nameIndex: this.nameIndex, standNumber: this.standNumber, apronNumber: this.apronNumber, version: d.version };
  }

  loadState(raw: unknown): void {
    const o = raw as { runways: Runway[]; taxiways: Taxiway[]; aprons: Apron[]; stands: Stand[]; towers?: Tower[]; nextId: number; nameIndex: number; standNumber: number; version: number };
    const d = this.data;
    d.runways = o.runways;
    d.taxiways = o.taxiways;
    d.aprons = o.aprons;
    d.stands = o.stands;
    this.towerList.splice(0, this.towerList.length, ...(o.towers ?? []).map((t) => ({ ...t, headingDeg: t.headingDeg ?? 0 })));
    const g = raw as { roads?: ServiceRoad[]; depots?: Depot[]; buildings?: Building[] };
    this.buildingList.splice(0, this.buildingList.length, ...(g.buildings ?? []));
    this.roadList.splice(0, this.roadList.length, ...(g.roads ?? []));
    this.depotList.splice(0, this.depotList.length, ...(g.depots ?? []));
    this.nextId = o.nextId;
    this.nameIndex = o.nameIndex;
    this.standNumber = o.standNumber;
    this.apronNumber = (raw as { apronNumber?: number }).apronNumber ?? o.aprons.length;
    this.undoStack = [];
    this.redoStack = [];
    // Every intersection is a junction (user, 2026-11-17): older layouts split here. Idempotent, so newer saves load unchanged.
    const ids = d.taxiways.map((t) => t.id);
    this.sectionize(ids, ids, () => undefined);
    this.refresh();
    d.version = o.version + 1;
  }

  /** Folds the airfield into a state hash. */
  hash(h: number): number {
    let acc = foldU32(h, this.nextId);
    const r = (v: number): number => Math.round(v * 2);
    for (const x of this.data.runways) {
      acc = foldU32(foldU32(foldU32(acc, x.id), r(x.x1)), r(x.y1));
      acc = foldU32(foldU32(foldU32(acc, x.headingDeg), x.lengthM), x.works ? x.works.doneTick % 0xffffffff : 0);
      acc = foldU32(acc, (x.pads?.a === 'left' ? 1 : x.pads?.a === 'right' ? 2 : 0) + (x.pads?.b === 'left' ? 4 : x.pads?.b === 'right' ? 8 : 0));
    }
    for (const t of this.data.taxiways) {
      acc = foldU32(foldU32(foldU32(acc, t.id), t.points.length), t.line ?? t.id);
      acc = foldU32(foldU32(acc, codeIndex(t.maxCode)), (t.closed ? 1 : 0) + (t.oneWay ? 2 : 0) + ((t.preferred ?? 0) + 1) * 4);
      acc = foldU32(foldU32(acc, surfaceRank(t.surface)), t.works ? t.works.doneTick % 0xffffffff : 0);
      for (const h of t.holds ?? []) acc = foldU32(foldU32(acc, h.runwayId * 2 + (h.side > 0 ? 1 : 0)), h.distM);
      for (const p of t.points) acc = foldU32(foldU32(acc, r(p.x)), r(p.y));
    }
    for (const a of this.data.aprons) acc = foldU32(foldU32(foldU32(acc, a.id), a.polygon.length), a.holes?.length ?? 0);
    for (const s of this.data.stands) {
      acc = foldU32(foldU32(foldU32(acc, s.id), r(s.x)), r(s.y));
      acc = foldU32(foldU32(acc, s.upgrades ?? 0), s.upgradeWorks ? s.upgradeWorks.doneTick % 0xffffffff : 0);
      acc = s.gate ? foldU32(foldU32(foldU32(acc, s.gate.building), s.gate.x), s.gate.y) : foldU32(acc, 0xffffffff);
    }
    for (const t of this.towerList) acc = foldU32(foldU32(foldU32(foldU32(acc, t.id), t.level), t.cost), r(t.x) * 64 + r(t.y));
    for (const x of this.roadList) {
      acc = foldU32(foldU32(acc, x.id), x.points.length);
      for (const p of x.points) acc = foldU32(foldU32(acc, r(p.x)), r(p.y));
    }
    for (const x of this.depotList) acc = foldU32(foldU32(foldU32(acc, x.id), r(x.x) * 64 + r(x.y)), x.headingDeg);
    for (const x of this.buildingList) acc = foldU32(foldU32(foldU32(foldU32(acc, x.id), r(x.x) * 64 + r(x.y)), x.headingDeg), BUILDING_KINDS.indexOf(x.kind) * 8 + (x.fireVehicles ?? 0));
    return acc;
  }
}
