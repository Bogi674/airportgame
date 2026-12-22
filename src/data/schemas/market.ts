import { z } from 'zod';

const scopeNumbers = <T extends z.ZodTypeAny>(v: T) => z.object({ regional: v, national: v, international: v }).strict();
const band = z.tuple([z.number().positive(), z.number().positive()]);

/** Destinations, flight series, airline satisfaction and growth (docs/DESIGN_REVISION_4.md section 3, values D9 to D16). */
export const marketSchema = z
  .object({
    destinations: z
      .object({
        count: z.number().int().positive(),
        minKm: z.number().positive(),
        maxKm: z.number().positive(),
        minSize: z.number().int().positive(),
        maxSize: z.number().int().positive(),
        /** Share of generated destinations that flights reach as international (T20). */
        internationalShare: z.number().min(0).max(1),
        regions: z.array(z.string()).length(6),
        syllables: z.object({ start: z.array(z.string()).min(8), middle: z.array(z.string()).min(2), end: z.array(z.string()).min(8) }).strict(),
      })
      .strict(),
    series: z
      .object({
        contractWeeks: z.number().int().positive(),
        renewalWeeks: z.number().int().positive(),
        onSigning: scopeNumbers(z.number().int().positive()),
        perStar: z.number().int().nonnegative(),
        largeTypesStars: z.number().int().nonnegative(),
        largeTypeCodes: z.array(z.enum(['A', 'B', 'C', 'D', 'E', 'F'])),
        windowMin: z.number().int().positive(),
        windowStartFirstMin: z.number().int().nonnegative(),
        windowStartLastMin: z.number().int().nonnegative(),
        slotStepMin: z.number().int().positive(),
        patterns: z.array(z.object({ id: z.enum(['daily', 'weekdays', 'alternate', 'twiceWeekly', 'weekend']), weight: z.number().positive() }).strict()).min(1),
        stageKm: scopeNumbers(band),
      })
      .strict(),
    satisfaction: z
      .object({
        start: z.number(),
        min: z.number(),
        max: z.number(),
        unplacedFlight: z.number(),
        /** Happiness change of an international flight cancelled because the international flow is missing (T79). */
        cancelledFlight: z.number(),
        delayedFlight: z.number(),
        onTimeFlight: z.number(),
        outsideWindowFlight: z.number(),
        weeklyDrift: z.number().nonnegative(),
        onTimeMin: z.number().positive(),
        cancelBelow: z.number(),
        cancelWeeks: z.number().int().positive(),
        endBelow: z.number(),
        endWeeks: z.number().int().positive(),
      })
      .strict(),
    approach: z.object({ everyDays: z.number().int().positive(), chancePerStar: z.number().nonnegative() }).strict(),
    stars: z.object({ cuts: z.array(z.number()).min(1) }).strict(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.destinations.minKm > d.destinations.maxKm) {
      ctx.addIssue({ code: 'custom', path: ['destinations', 'minKm'], message: 'minKm must not exceed maxKm' });
    }
    if (d.destinations.minSize > d.destinations.maxSize) {
      ctx.addIssue({ code: 'custom', path: ['destinations', 'minSize'], message: 'minSize must not exceed maxSize' });
    }
    if (d.series.windowStartFirstMin > d.series.windowStartLastMin) {
      ctx.addIssue({ code: 'custom', path: ['series', 'windowStartFirstMin'], message: 'windowStartFirstMin must not exceed windowStartLastMin' });
    }
    if (d.series.renewalWeeks >= d.series.contractWeeks) {
      ctx.addIssue({ code: 'custom', path: ['series', 'renewalWeeks'], message: 'renewalWeeks must be less than contractWeeks' });
    }
    for (const scope of ['regional', 'national', 'international'] as const) {
      const b = d.series.stageKm[scope];
      if (b[0] > b[1]) {
        ctx.addIssue({ code: 'custom', path: ['series', 'stageKm', scope], message: `stageKm.${scope} min exceeds max` });
      }
    }
    const sat = d.satisfaction;
    if (sat.min > sat.start || sat.start > sat.max) {
      ctx.addIssue({ code: 'custom', path: ['satisfaction', 'start'], message: 'satisfaction start must lie between min and max' });
    }
    if (sat.endBelow > sat.cancelBelow) {
      ctx.addIssue({ code: 'custom', path: ['satisfaction', 'endBelow'], message: 'endBelow must not exceed cancelBelow' });
    }
    for (let i = 1; i < d.stars.cuts.length; i++) {
      if (d.stars.cuts[i] <= d.stars.cuts[i - 1]) {
        ctx.addIssue({ code: 'custom', path: ['stars', 'cuts', i], message: 'stars.cuts must be strictly ascending' });
      }
    }
  });

export type MarketData = z.infer<typeof marketSchema>;
export type SeriesPattern = MarketData['series']['patterns'][number]['id'];
