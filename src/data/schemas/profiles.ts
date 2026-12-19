import { z } from 'zod';

/** Passenger profile ids. A profile id is its index in this list. */
export const PROFILE_KEYS = ['business', 'leisure', 'family', 'budget', 'premium', 'crew'] as const;

const profile = z.strictObject({
  leadMin: z.number().nonnegative(),
  walkSpeed: z.number().positive(),
  patienceS: z.number().nonnegative(),
  spend: z.number().nonnegative(),
  bagsPerPax: z.number().nonnegative(),
  mix: z.number().nonnegative(),
  /** Weights for group sizes 1 to maxGroup, index 0 is size 1 (docs/DESIGN_REVISION_4.md D24). */
  groupSize: z.array(z.number().int().nonnegative()),
});

export const profilesSchema = z
  .strictObject({
    capacity: z.number().int().positive(),
    passengers: z.strictObject({ note: z.string(), capacity: z.number().int().positive() }),
    maxGroup: z.number().int().positive(),
    sampleCap: z.number().int().positive(),
    paxMotion: z.strictObject({
      note: z.string(),
      separationM: z.number().positive(),
      sepGain: z.number().positive().max(1),
      sepMaxM: z.number().positive(),
      settleDwellM: z.number().positive(),
      arriveM: z.number().positive(),
      catchUpMax: z.number().min(1),
      catchUpDistM: z.number().positive(),
      replanTicks: z.number().int().positive(),
      bodyRadiusM: z.number().positive().max(0.24),
      sightSubs: z.number().int().positive(),
      lookaheadSubs: z.number().int().positive(),
      waypointJitterM: z.number().nonnegative().max(0.5),
      stillM: z.number().positive(),
      fieldCache: z.number().int().positive(),
      fieldRadiusSubs: z.number().int().positive(),
      wideFieldCache: z.number().int().positive(),
      pocketSubs: z.number().int().positive(),
      laneRightM: z.number().nonnegative(),
      pairGapM: z.number().positive(),
      pairSideM: z.number().nonnegative(),
      jitterM: z.number().nonnegative(),
      dwellPairM: z.number().nonnegative().max(0.9),
      dwellSpreadSpots: z.number().int().positive(),
      sideStepShare: z.number().positive().max(1),
      sepScan: z.number().int().positive(),
      settledEvery: z.number().int().positive(),
      sepEvery: z.number().int().positive(),
      restM: z.number().positive(),
      speedJitter: z.number().nonnegative().max(0.5),
    }),
    walkSample: z.strictObject({
      note: z.string(),
      dwellRingCells: z.number().int().positive().max(8),
      dwellTries: z.number().int().positive(),
      queueRunCells: z.number().int().positive(),
      seatReachCells: z.number().int().positive().max(12),
      beltAsset: z.string(),
      beltPathM: z.array(z.tuple([z.number(), z.number()])).min(2),
      beltLinkM: z.number().nonnegative(),
    }),
    arrivalSpread: z.number().min(0).max(1),
    boardingHoldS: z.number().nonnegative(),
    profiles: z.strictObject({
      business: profile,
      leisure: profile,
      family: profile,
      budget: profile,
      premium: profile,
      crew: profile,
    }),
  })
  .superRefine((d, ctx) => {
    const sum = PROFILE_KEYS.reduce((acc, k) => acc + d.profiles[k].mix, 0);
    if (Math.abs(sum - 1) > 1e-6) ctx.addIssue({ code: 'custom', message: `profile mix sums to ${sum}, expected 1` });
    const spiral = (2 * d.walkSample.dwellRingCells + 1) ** 2;
    if (d.walkSample.dwellTries > spiral) {
      ctx.addIssue({ code: 'custom', message: 'walkSample.dwellTries is above the spiral size' });
    }
    for (const k of PROFILE_KEYS) {
      const weights = d.profiles[k].groupSize;
      const total = weights.reduce((acc, w) => acc + w, 0);
      if (weights.length !== d.maxGroup || total <= 0) {
        ctx.addIssue({ code: 'custom', message: `profiles.${k}.groupSize needs maxGroup weights with a positive sum` });
      }
    }
  });

export type ProfilesData = z.infer<typeof profilesSchema>;
