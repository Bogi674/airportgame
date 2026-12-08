import type { BuildingKind } from '@shared/airfield';
import { create } from 'zustand';
import type { Approach, CodeLetter, StandSize, StandType, Surface } from '@shared/airfield';
import type { Problem } from '@shared/validate';
import { BAGGAGE } from '@data/index';
import type { BagKind } from '@shared/baggageNodes';
import type { BagRot } from '../tools/baggageTool';
import type { FixtureRot } from '../tools/fixtureRot';

/** Turn steps of a GA block or a new terminal, the same for R, Shift+R and the build panel buttons. */
export const BLOCK_TURN_DEG = { step: 90, fine: 15 } as const;

export type Tool = 'select' | 'runway' | 'taxiway' | 'taxilane' | 'rapidExit' | 'parallel' | 'turnPad' | 'apron' | 'apronRemove' | 'apronExtend' | 'stands' | 'gaBlock' | 'terminal' | 'tower' | 'road' | 'depot' | 'building' | 'demolish' | 'lineDemolish' | 'queueLine';

export type TerminalSub = 'foundation' | 'floor' | 'wall' | 'door' | 'opening' | 'fixture' | 'zone' | 'bagNode' | 'prop' | 'unit' | 'move';

/**
 * A placed item being moved (T85): its building, the logical cell (fixture) or a point in grid meters (prop) that
 * names it, what it is and the facing it will be dropped with.
 */
export type MovingItem =
  | { kind: 'fixture'; building: number; x: number; y: number; f: number; level: number; mode: number; rot: 0 | 1 | 2 | 3 }
  | { kind: 'prop'; building: number; x: number; y: number; asset: string; rot: 0 | 1 | 2 | 3 };

/** Snap mode of a placement tool: the construction grid, or free placement. */
export type SnapMode = 'grid' | 'free';

/**
 * The tools that place on the construction grid (task T42, R3). The runway
 * and taxiway tools use it as their lowest priority snap, after their own node, end and segment snaps.
 */
export const GRID_TOOLS: readonly Tool[] = ['runway', 'taxiway', 'taxilane', 'apron', 'apronRemove', 'apronExtend', 'stands', 'gaBlock', 'terminal', 'tower', 'road', 'depot', 'building'];

/** Snap mode of one tool: grid unless the player switched that tool to free. */
export function snapModeOf(modes: Partial<Record<Tool, SnapMode>>, tool: Tool): SnapMode {
  return modes[tool] ?? 'grid';
}

/** What a line demolish stroke cuts (DEM2): every laid object has one. Later laid objects, such as conveyor belts, join this list. */
export type LineKind = 'runway' | 'taxiway' | 'road';

/** Bulldoze modes of UI revision 6: click one item, or drag a box and filter by type. */
export type BulldozeMode = 'single' | 'area';

/** Type rows of the area bulldoze checklist (UI revision 6 section 5.6 plus the airfield rows, owner 2026-11-25). */
export const AREA_KINDS = ['walls', 'floors', 'doors', 'furniture', 'stations', 'amenities', 'decoration', 'info', 'zones', 'pavement', 'stands', 'runways', 'roads', 'buildings'] as const;
export type AreaKind = (typeof AREA_KINDS)[number];

/** A world box of the area bulldoze, corners in meters: x0,y0 is the press corner, x1,y1 the release corner. */
export interface AreaBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Compass heading of the box's up side; missing means north, the world axes. */
  headingDeg?: number;
}

export interface Selection {
  kind: 'runway' | 'taxiway' | 'apron' | 'stand' | 'terminal' | 'bagNode' | 'tower' | 'road' | 'depot' | 'building';
  id: number;
}

interface ToolState {
  tool: Tool;
  /** Open category of the left toolbar, its tab in the bottom build menu, and whether the menu is shown. */
  category: string | null;
  menuTab: string;
  menuOpen: boolean;
  /** Runway tool mode: build a new one, or extend or shorten an existing one at an end. */
  runwayMode: 'new' | 'extend';
  /** Taxiway tool mode: build, extend from an end, trim an end back, or cut a section out. */
  taxiMode: 'new' | 'extend';
  /** Whether the bottom options panel is shown. The left rail toggles it. */
  barOpen: boolean;
  code: CodeLetter;
  surface: Surface;
  tier: number;
  approach: Approach;
  standType: StandType;
  standSize: StandSize;
  /** Apron tool: free polygon or rectangle (docs/DESIGN_REVISION_2.md section 4). */
  apronMode: 'polygon' | 'rect';
  /** Heading the player gave the next stand with R, or null while it faces the nearest centerline on its own. */
  standHeading: number | null;
  /** Heading the armed stand ghost faces now, auto or set, for the build panel (BUG1). */
  standFacing: number;
  exitAngle: 30 | 45 | 90;
  /** Threshold the rapid exit serves landings over: A, or B for landings the other way. R flips it. */
  exitFrom: 'a' | 'b';
  connectors: number;
  gaCount: number;
  /** ATC tower tool: the level to build, from 1 to the top of the tower ladder. */
  towerLevel: number;
  /** Depot tool: compass heading of the door side, a multiple of 90, turned with R. */
  depotHeading: number;
  /** Building tool: which supporting building to place (T65). */
  buildingKind: BuildingKind;
  /** Rotation of stand rows, GA blocks and new terminals in degrees, relative to the nearest runway (or the site axis). */
  rowHeading: number;
  /** Where the confirm or cancel popup is shown on screen, or null. */
  confirmAt: { x: number; y: number } | null;
  /** Terminal sub tool and its options. */
  tSub: TerminalSub;
  floorType: 1 | 2 | 3;
  wallType: 1 | 2;
  fixtureId: number;
  /** Rotation of the two cell fixture about to be placed. R cycles it. */
  fixtureRot: FixtureRot;
  zoneType: 1 | 2 | 3 | 4 | 5;
  /** Tenant category of the unit tool (T32), an index into TENANT_CATEGORY_KEYS. */
  unitCategory: number;
  /** Zone tool: paint a rectangle by drag (false) or a brush over every cell the pointer enters (true). */
  zoneBrush: boolean;
  /** Door tool: a plain door (3) or a staff door (4), see WALL in business.ts. */
  doorType: 3 | 4;
  /** Opening tool (T99): the kind as an index into OPENING_IDS, the wall side a door swings to and 1 when it is mirrored along the wall. R toggles the side. */
  openingKind: number;
  openingSide: 0 | 1;
  openingFlip: 0 | 1;
  /** Fixture tool: the security exit level (1 staffed lane, 2 automated exit lane, 3 revolving exit door). */
  fixtureLevel: 1 | 2 | 3;
  /** Fixture tool: the mode of passport and eGate (0 departure, 1 arrival) or the use of a security lane (0 passengers, 1 staff). */
  fixtureMode: 0 | 1;
  /** Baggage node tool: the kind, its rotation turned with R, the bay width and carousel length in cells, and whether a machine stands outside a valid screening room. */
  bagKind: BagKind;
  bagRot: BagRot;
  bagWidth: number;
  bagCarousel: number;
  bagRoomWarn: boolean;
  /** Prop tool (T76): the catalog asset to place and its quarter turns, turned with R. */
  propAsset: string;
  propRot: 0 | 1 | 2 | 3;
  selection: Selection | null;
  /** The selected object opened in the panel's Edit mode (UI revision 6 section 5.6), or null while the panel shows Select mode. */
  editSel: Selection | null;
  /** Id of the construction grid offered near the cursor, or null when the cursor is out of reach of every grid. Set by the tool controller. */
  gridId: string | null;
  /** Snap mode per placement tool, persistent, with Alt as a temporary override while held. */
  snapMode: Partial<Record<Tool, SnapMode>>;
  /** True while Alt is held, so the context bar shows the live snap mode. */
  altHeld: boolean;
  /** Fixture picked by the select tool inside a terminal: the anchor cell in logical cells, or null. */
  fixturePick: { building: number; x: number; y: number } | null;
  /** Screen point of the click that picked a fixture or prop, with the map size, where the item popup opens (T86). */
  pickAt: { x: number; y: number; maxX: number; maxY: number } | null;
  /** Door or window picked by the select tool inside a terminal: the first edge it covers, as Opening.h, x and y, or null (T99). */
  openingPick: { building: number; h: 0 | 1; x: number; y: number } | null;
  /** Prop picked by the select tool inside a terminal: a point on it in grid meters, or null (T85). */
  propPick: { building: number; x: number; y: number } | null;
  /** Queue line picked by the select tool inside a terminal: its building and the clicked point in grid meters, or null. */
  queueLinePick: { building: number; x: number; y: number } | null;
  /** A placed fixture or prop picked up by Move, following the cursor as a ghost until it is dropped (T85). */
  moving: MovingItem | null;
  /** Line demolish (DEM2): the kind of laid object the stroke cuts. */
  lineKind: LineKind;
  /** The wall tool removes walls along the stroke instead of building them (DEM2). */
  wallRemove: boolean;
  bulldozeMode: BulldozeMode;
  /** The box of the area bulldoze once dragged, or null while none is drawn. */
  areaBox: AreaBox | null;
  /** Checked type rows of the area bulldoze. Floors start unchecked so a sweep never lifts a terminal floor by accident. */
  areaFilter: Record<AreaKind, boolean>;
  /** What the active tool wants the player to do next. */
  hint: string | null;
  /** Why the preview is invalid, with the parcels to buy when land is the problem. */
  problem: Problem | null;
  buy: { ids: number[]; cost: number } | null;
  set(partial: Partial<Omit<ToolState, 'set'>>): void;
}

export const useToolStore = create<ToolState>((set) => ({
  tool: 'select',
  category: null,
  menuTab: '',
  menuOpen: false,
  runwayMode: 'new',
  taxiMode: 'new',
  barOpen: true,
  code: 'C',
  surface: 'asphalt',
  tier: 1,
  approach: 'precision',
  standType: 'remote',
  standSize: 'medium',
  apronMode: 'polygon',
  standHeading: null,
  standFacing: 0,
  exitAngle: 30,
  exitFrom: 'a',
  connectors: 3,
  gaCount: 6,
  towerLevel: 1,
  depotHeading: 0,
  buildingKind: 'fuelFarm',
  rowHeading: 0,
  confirmAt: null,
  tSub: 'foundation',
  floorType: 2,
  wallType: 1,
  fixtureId: 1,
  fixtureRot: 0,
  zoneType: 1,
  unitCategory: 0,
  zoneBrush: false,
  doorType: 3,
  openingKind: 1,
  openingSide: 0,
  openingFlip: 0,
  fixtureLevel: 1,
  fixtureMode: 0,
  bagKind: 'machine',
  bagRot: 0,
  bagWidth: BAGGAGE.footprints.bay.widths[0],
  bagCarousel: BAGGAGE.carousel.sizes[BAGGAGE.carousel.defaultSize].w,
  bagRoomWarn: false,
  propAsset: 'bench.beam3',
  propRot: 0,
  selection: null,
  editSel: null,
  gridId: null,
  snapMode: {},
  altHeld: false,
  fixturePick: null,
  pickAt: null,
  propPick: null,
  queueLinePick: null,
  openingPick: null,
  moving: null,
  lineKind: 'runway',
  wallRemove: false,
  bulldozeMode: 'single',
  areaBox: null,
  areaFilter: { walls: true, floors: false, doors: true, furniture: true, stations: true, amenities: true, decoration: true, info: true, zones: false, pavement: false, stands: true, runways: false, roads: true, buildings: true },
  hint: null,
  problem: null,
  buy: null,
  set: (partial) => set(partial),
}));

// The Edit mode belongs to one selected object: a different selection, or none, closes it, so reselecting later opens Select mode.
useToolStore.subscribe((s) => {
  const e = s.editSel;
  if (e && (!s.selection || s.selection.kind !== e.kind || s.selection.id !== e.id)) s.set({ editSel: null });
});
