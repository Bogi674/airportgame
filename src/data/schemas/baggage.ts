import { z } from 'zod';

const positive = z.number().positive();
const positiveInt = z.number().int().positive();
const cell = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]);

/** Automatic baggage network values, docs/BAGGAGE.md section 11. */
export const baggageSchema = z
  .strictObject({
    version: z.literal(1),
    note: z.string(),
    beltSpeedMps: positive,
    linkCapacityBagsPerHour: positive,
    maxLinkLengthM: positive,
    dropPoint: z.strictObject({ bufferBags: positive }),
    screeningMachine: z.strictObject({ secondsPerBag: positive, bufferBags: positive, officers: positive }),
    bay: z.strictObject({
      depthM: positive,
      slotWidthM: positive,
      bufferBags: positive,
      loadSecondsPerBag: positive,
      stagingLaneM: positive,
      /** Turn radius of a train on its way into a slot; the road connection point sits two of these beyond the lanes (T78). */
      turnRadiusM: positive,
    }),
    carousel: z.strictObject({
      sizes: z.array(z.strictObject({ id: z.string(), w: positiveInt, capacityBags: positive, cost: positive })).min(1),
      defaultSize: z.number().int().nonnegative(),
    }),
    footprints: z.strictObject({
      machine: z.strictObject({ w: positiveInt, d: positiveInt, in: cell, out: cell }),
      bay: z.strictObject({ widths: z.array(positiveInt).min(1), d: positiveInt, in: cell, outFromRight: z.number().int().nonnegative() }),
      carousel: z.strictObject({ d: positiveInt, in: cell }),
    }),
    screeningRoom: z.strictObject({ minAreaM2: positive }),
    loadingDeadlineMin: positive,
    lateBagHoldMin: positive,
    missingBagWeight: positive,
    linkCostPerM: positive,
    linkUpkeepPctPerYear: positive,
    costs: z.strictObject({ machine: positive, bayPerCell: positive }),
  })
  .superRefine((d, ctx) => {
    if (d.carousel.defaultSize >= d.carousel.sizes.length) {
      ctx.addIssue({ code: 'custom', path: ['carousel', 'defaultSize'], message: 'defaultSize must index carousel.sizes' });
    }
    const m = d.footprints.machine;
    if (m.in[0] >= m.w || m.in[1] >= m.d) {
      ctx.addIssue({ code: 'custom', path: ['footprints', 'machine', 'in'], message: 'machine in cell out of footprint bounds' });
    }
    if (m.out[0] >= m.w || m.out[1] >= m.d) {
      ctx.addIssue({ code: 'custom', path: ['footprints', 'machine', 'out'], message: 'machine out cell out of footprint bounds' });
    }
    const b = d.footprints.bay;
    const minBayW = Math.min(...b.widths);
    if (b.in[1] >= b.d || b.in[0] >= minBayW) {
      ctx.addIssue({ code: 'custom', path: ['footprints', 'bay', 'in'], message: 'bay in cell out of footprint bounds' });
    }
    if (b.outFromRight >= minBayW) {
      ctx.addIssue({ code: 'custom', path: ['footprints', 'bay', 'outFromRight'], message: 'bay outFromRight out of footprint bounds' });
    }
    const c = d.footprints.carousel;
    const minCarW = Math.min(...d.carousel.sizes.map((s) => s.w));
    if (c.in[1] >= c.d || c.in[0] >= minCarW) {
      ctx.addIssue({ code: 'custom', path: ['footprints', 'carousel', 'in'], message: 'carousel in cell out of footprint bounds' });
    }
  });

export type BaggageData = z.infer<typeof baggageSchema>;
