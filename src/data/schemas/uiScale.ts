import { z } from 'zod';

/** UI scale choices and the Auto width tiers. Every Auto percent must be one of the listed choices. */
export const uiScaleSchema = z
  .strictObject({
    note: z.string(),
    percents: z.array(z.number().int().positive()).min(1),
    auto: z
      .array(z.strictObject({ minWidth: z.number().nonnegative(), percent: z.number().int().positive() }))
      .min(1),
  })
  .refine((d) => d.auto[0]?.minWidth === 0, 'the first Auto tier starts at 0')
  .refine((d) => d.auto.every((t, i) => i === 0 || t.minWidth > (d.auto[i - 1]?.minWidth ?? Infinity)), 'Auto tiers rise by minWidth')
  .refine((d) => d.auto.every((t) => d.percents.includes(t.percent)), 'every Auto percent is a listed choice');

export type UiScaleData = z.infer<typeof uiScaleSchema>;
