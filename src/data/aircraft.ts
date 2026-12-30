import { z } from 'zod';
import raw from './aircraft/aircraft.mvp.json';
import wakeJson from './wake.json';

const surface = z.enum(['asphalt', 'concrete', 'gravel', 'grass', 'dirt']);

const spriteOverrideSchema = z.strictObject({
  base: z.string().min(1),
  calibration: z.string().optional(),
  plugFwd: z.number().optional(),
  plugAft: z.number().optional(),
  winglet: z.string().optional(),
  ext: z.number().optional(),
  span: z.number().positive().optional(),
  upperEnd: z.number().positive().optional(),
  windows: z.boolean().optional(),
  rake: z.number().nonnegative().optional(),
  ttail: z.boolean().optional(),
  engine: z
    .strictObject({
      len: z.number().positive().optional(),
      d: z.number().positive().optional(),
      chevrons: z.boolean().optional(),
      fan_end: z.number().positive().optional(),
      flow: z.enum(['separate', 'longduct']).optional(),
      blades: z.number().int().positive().optional(),
      prop_d: z.number().positive().optional(),
    })
    .optional(),
  wing: z
    .strictObject({
      c: z.number().positive().optional(),
      sb: z.number().positive().optional(),
      kink: z.number().positive().optional(),
      tip: z.number().positive().optional(),
    })
    .optional(),
});

const aircraftSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  family: z.string(),
  phase: z.number(),
  release: z.enum(['mvp1', 'mvp2']),
  role: z.string(),
  icaoType: z.string(),
  generation: z.enum(['classic', 'mature', 'modern']),
  dimensions: z.strictObject({
    lengthM: z.number().positive(),
    wingspanM: z.number().positive(),
    heightM: z.number().positive(),
    fuselageWidthM: z.number().positive(),
    wheelbaseM: z.number().positive(),
    mainGearTrackM: z.number().positive(),
  }),
  weights: z.strictObject({ mtowKg: z.number().positive(), mlwKg: z.number().positive(), oewKg: z.number().positive() }),
  capacity: z.strictObject({ seatsTypical: z.number().int().nonnegative(), seatsMax: z.number().int().nonnegative(), maxPayloadKg: z.number().positive().optional() }),
  engines: z.strictObject({ count: z.number().int().positive(), type: z.enum(['piston', 'turboprop', 'turbofan']), model: z.string().optional(), thrustKN: z.number().positive().optional(), powerKW: z.number().positive().optional() }),
  performance: z.strictObject({
    rangeKm: z.number().positive(),
    cruiseKmh: z.number().positive(),
    ceilingM: z.number().positive(),
    takeoffFieldM: z.number().positive(),
    landingFieldM: z.number().positive(),
    vrefKt: z.number().positive(),
  }),
  surfaces: z.array(surface).min(1),
  /** Stand geometry in meters from the nose tip: nose gear, door stations for jet bridges, fuel coupling (v to the right). */
  stand: z
    .strictObject({
      noseGearM: z.number().positive(),
      doorStationsM: z.array(z.number().positive()),
      fuelCouplingM: z.strictObject({ u: z.number().positive(), v: z.number().positive() }),
    })
    .optional(),
  sprite: spriteOverrideSchema,
  derivedForReading: z.strictObject({ code: z.enum(['A', 'B', 'C', 'D', 'E', 'F']), wake: z.enum(['L', 'M', 'H', 'J']), approachCategory: z.enum(['A', 'B', 'C', 'D', 'E']) }),
});

export type AircraftSpec = z.infer<typeof aircraftSchema>;
export type WakeCat = 'L' | 'M' | 'H' | 'J';
export const WAKE_ORDER: readonly WakeCat[] = ['L', 'M', 'H', 'J'];

/** Code letter from wingspan (docs/GAME_DESIGN.md section 5). */
export function codeFromSpan(spanM: number): 'A' | 'B' | 'C' | 'D' | 'E' | 'F' {
  if (spanM < 15) return 'A';
  if (spanM < 24) return 'B';
  if (spanM < 36) return 'C';
  if (spanM < 52) return 'D';
  if (spanM < 65) return 'E';
  return 'F';
}

export function wakeFromMtow(mtowKg: number, icaoType?: string): WakeCat {
  if (icaoType === 'A388' || icaoType === 'A225' || mtowKg > 500000) return 'J';
  if (mtowKg <= 7000) return 'L';
  if (mtowKg <= 136000) return 'M';
  return 'H';
}

export function approachFromVref(vrefKt: number): 'A' | 'B' | 'C' | 'D' | 'E' {
  if (vrefKt < 91) return 'A';
  if (vrefKt <= 120) return 'B';
  if (vrefKt <= 140) return 'C';
  if (vrefKt <= 165) return 'D';
  return 'E';
}

/** Game pavement load per docs/GAME_DESIGN.md section 6: gear factor and main wheel count by size class. */
export function mainWheelCount(a: AircraftSpec): number {
  const t = a.weights.mtowKg;
  if (t < 7000) return 2;
  if (t < 40000) return 4;
  if (t < 100000) return 4;
  if (t < 280000) return 8;
  return 12;
}

export function gearFactor(a: AircraftSpec): number {
  const t = a.weights.mtowKg;
  if (t < 7000) return 1.0;
  if (t < 100000) return 0.8;
  if (t < 280000) return 0.65;
  return 0.55;
}

export function acr(a: AircraftSpec, surface: 'asphalt' | 'concrete' | 'gravel' | 'grass' | 'dirt'): number {
  return ((a.weights.mtowKg / 1000) * gearFactor(a)) / Math.sqrt(mainWheelCount(a)) * (surface === 'concrete' ? 1.1 : 1.0);
}

const spriteEngineSchema = z.strictObject({
  kind: z.enum(['fan', 'rear', 'prop']),
  y: z.number(),
  x: z.number(),
  len: z.number(),
  d: z.number(),
  flow: z.enum(['separate', 'longduct']).optional(),
  fan_end: z.number().optional(),
  core_r: z.number().optional(),
  chevrons: z.boolean().optional(),
  aft_fairing: z.boolean().optional(),
  fair_len: z.number().optional(),
  stage: z.string().optional(),
  prop_d: z.number().optional(),
  blades: z.number().optional(),
  phase: z.number().optional(),
});

const spriteBaseSchema = z.strictObject({
  name: z.string(),
  L: z.number(),
  span: z.number(),
  fw: z.number(),
  nose: z.number(),
  nose_n: z.number(),
  nose_m: z.number(),
  tail: z.number(),
  tail_end: z.number(),
  tail_p: z.number().optional(),
  wing: z.strictObject({
    x: z.number(),
    c: z.number(),
    sweep: z.number(),
    kink: z.number(),
    tip: z.number(),
    sb: z.number(),
    te_in: z.number().optional(),
    winglet: z.string().optional(),
    ext: z.number().optional(),
    high: z.boolean().optional(),
    root_y: z.number().optional(),
    rake: z.number().optional(),
    rake_extra: z.number().optional(),
    kink_round: z.number().optional(),
    aileron: z.number().optional(),
    tracks: z.array(z.number()).optional(),
    track_len: z.number().optional(),
    track_w: z.number().optional(),
  }),
  hstab: z.strictObject({
    x: z.number(),
    c: z.number(),
    sweep: z.number(),
    span: z.number(),
    tip: z.number(),
    ttail: z.boolean().optional(),
  }),
  fin: z.strictObject({ x0: z.number(), x1: z.number(), w: z.number(), dorsal: z.number().optional() }).optional(),
  engines: z.array(spriteEngineSchema).optional(),
  nose_prop: z.strictObject({ d: z.number(), blades: z.number(), spinner: z.number().optional(), phase: z.number().optional() }).optional(),
  ws: z
    .strictObject({
      y: z.number(),
      d: z.number(),
      c: z.number(),
      style: z.string().optional(),
      wf: z.number().optional(),
      k: z.number().optional(),
      kb: z.number().optional(),
      side: z.number().optional(),
      divs: z.array(z.number()).optional(),
    })
    .optional(),
  doors: z.array(z.number()).optional(),
  door_len: z.number().optional(),
  door_inset: z.number().optional(),
  door_w: z.number().optional(),
  overwing: z.array(z.number()).optional(),
  windows: z.array(z.number()).nullable().optional(),
  win_r: z.number().optional(),
  win_inset: z.number().optional(),
  rear_window: z.array(z.number()).optional(),
  upper: z.strictObject({ y0: z.number(), y1: z.number(), w: z.number(), win: z.array(z.number()) }).optional(),
  sponsons: z.array(z.array(z.number())).optional(),
  tail_color: z.string().optional(),
  gear: z.strictObject({ nose: z.number().positive(), wheelbase: z.number().positive(), track: z.number().positive() }).optional(),
  heights: z.strictObject({ wing: z.number().positive(), stab: z.number().positive() }).optional(),
});

export type SpriteEngine = z.infer<typeof spriteEngineSchema>;
export type SpriteBase = z.infer<typeof spriteBaseSchema>;

export const aircraftFileSchema = z
  .strictObject({
    version: z.literal(1),
    units: z.string(),
    note: z.string(),
    aircraft: z.array(aircraftSchema).min(1),
    spriteBases: z.record(z.string(), spriteBaseSchema),
  })
  .superRefine((data, ctx) => {
    for (let i = 0; i < data.aircraft.length; i++) {
      const a = data.aircraft[i];
      if (a.release === 'mvp1' && a.stand === undefined) {
        ctx.addIssue({ code: 'custom', path: ['aircraft', i, 'stand'], message: 'every released type needs stand geometry' });
      }
      if (!Object.hasOwn(data.spriteBases, a.sprite.base)) {
        ctx.addIssue({ code: 'custom', path: ['aircraft', i, 'sprite', 'base'], message: `unknown sprite base ${a.sprite.base}` });
      }
    }
  });

/** Stand geometry of a released type. Every released type has it, the schema checks that. */
export function standGeometry(a: AircraftSpec): NonNullable<AircraftSpec['stand']> {
  if (!a.stand) throw new Error(`no stand geometry for ${a.id}`);
  return a.stand;
}

const parsedAircraftFile = aircraftFileSchema.parse(raw);

/** Aircraft released in MVP 1, validated once at load. Index in this array is the type index used by the sim. */
export const AIRCRAFT: readonly AircraftSpec[] = parsedAircraftFile.aircraft.filter((a) => a.release === 'mvp1');

export const SPRITE_BASES: Record<string, SpriteBase> = parsedAircraftFile.spriteBases;

export const wakeSchema = z.strictObject({
  version: z.literal(1),
  note: z.string(),
  order: z.tuple([z.literal('L'), z.literal('M'), z.literal('H'), z.literal('J')]),
  minSeparationSec: z.array(z.array(z.number().nonnegative()).length(4)).length(4),
  runwayOccupancySec: z.strictObject({
    landingRollout: z.number().positive(),
    lineUp: z.number().positive(),
    crossing: z.number().positive(),
  }),
});

const wake = wakeSchema.parse(wakeJson);

/** Minimum seconds between two runway uses by leader and follower wake categories. */
export function wakeSeparationSec(leader: WakeCat, follower: WakeCat): number {
  return wake.minSeparationSec[WAKE_ORDER.indexOf(leader)][WAKE_ORDER.indexOf(follower)];
}

export const RUNWAY_OCCUPANCY = wake.runwayOccupancySec;
