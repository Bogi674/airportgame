import { SPRITE_BASES, type AircraftSpec, type SpriteBase, type SpriteEngine } from '@data/aircraft';

/**
 * Sprite variants (docs/AIRCRAFT_DATABASE.md section 5). A variant names a base and lists only what
 * differs: fuselage plugs and part overrides. This resolves it to a full geometry in meters.
 */
export interface SpriteVariant {
  base: string;
  plugFwd?: number;
  plugAft?: number;
  span?: number;
  winglet?: string;
  ext?: number;
  rake?: number;
  wing?: Partial<SpriteBase['wing']>;
  engine?: Partial<SpriteEngine>;
  ttail?: boolean;
  upperEnd?: number;
  windows?: boolean;
}

/** The longitudinal shift of the plug rule at a station of the base, nose at 0. */
export function plugShift(base: SpriteBase, v: Pick<SpriteVariant, 'plugFwd' | 'plugAft'>, station: number): number {
  const fwd = v.plugFwd ?? 0;
  const aft = v.plugAft ?? 0;
  if (station < base.wing.x - 1) return 0;
  return station > base.wing.x + base.wing.c + 1 ? fwd + aft : fwd;
}

/** Resolves a variant against its base. Pure, and returns a fresh object. */
export function resolveVariant(base: SpriteBase, v: SpriteVariant): SpriteBase {
  const fwd = v.plugFwd ?? 0;
  const aft = v.plugAft ?? 0;
  const at = (y: number): number => y + plugShift(base, v, y);
  const tailShift = fwd + aft;
  const wing: SpriteBase['wing'] = { ...base.wing, ...v.wing, x: base.wing.x + fwd };
  if (v.winglet !== undefined) wing.winglet = v.winglet;
  if (v.ext !== undefined) wing.ext = v.ext;
  if (v.winglet === 'none') wing.ext = 0;
  if (v.rake !== undefined) wing.rake = v.rake;
  const ext = wing.winglet && wing.winglet !== 'none' ? (wing.ext ?? 0.6) : 0;
  if (v.span !== undefined && v.wing?.sb === undefined) wing.sb = v.span / 2 - ext;
  // Engines are hung on the wing or the tail and move with what holds them.
  const engines = base.engines?.map((e) => ({ ...e, ...v.engine, x: e.x + (e.kind === 'rear' ? tailShift : fwd) }));
  const out: SpriteBase = {
    ...base,
    L: base.L + tailShift,
    span: v.span ?? base.span,
    wing,
    hstab: { ...base.hstab, x: base.hstab.x + tailShift, ...(v.ttail !== undefined ? { ttail: v.ttail } : {}) },
    ...(base.fin ? { fin: { ...base.fin, x0: base.fin.x0 + tailShift, x1: base.fin.x1 + tailShift, ...(base.fin.dorsal !== undefined ? { dorsal: base.fin.dorsal + tailShift } : {}) } } : {}),
    ...(engines ? { engines } : {}),
    ...(base.doors ? { doors: base.doors.map(at) } : {}),
    ...(base.overwing ? { overwing: base.overwing.map((y) => y + fwd) } : {}),
    ...(base.rear_window ? { rear_window: base.rear_window.map(at) } : {}),
    ...(base.sponsons ? { sponsons: base.sponsons.map((p) => p.map(at)) } : {}),
  };
  if (base.gear) out.gear = { ...base.gear, wheelbase: base.gear.wheelbase + fwd };
  if (base.windows) out.windows = v.windows === false ? null : [base.windows[0]!, at(base.windows[1]!), base.windows[2]!];
  if (base.upper) {
    const y1 = v.upperEnd ?? at(base.upper.y1);
    const win = base.upper.win;
    out.upper = { ...base.upper, y1, win: [win[0]!, Math.min(at(win[1]!), y1 - 1), win[2]!] };
  }
  return out;
}

const cache = new Map<string, SpriteBase>();

/** The full sprite geometry of a type, its base with the variant applied. Cached per type id. */
export function spriteOf(spec: AircraftSpec): SpriteBase {
  const hit = cache.get(spec.id);
  if (hit) return hit;
  const v = spec.sprite as SpriteVariant;
  const base = SPRITE_BASES[v.base];
  if (!base) throw new Error(`no sprite base ${v.base} for ${spec.id}`);
  const s = resolveVariant(base, v);
  // The published wheelbase and track win over the plug estimate.
  if (s.gear) s.gear = { ...s.gear, wheelbase: spec.dimensions.wheelbaseM, track: spec.dimensions.mainGearTrackM };
  cache.set(spec.id, s);
  return s;
}
