import { z } from 'zod';
import gseJson from '../gse.json';

const GSE_KINDS = new Set(gseJson.vehicles.map((v) => v.id));

const task = z.strictObject({
  id: z.string().min(1),
  /** Vehicle kind id from `gse.json` that must be docked while the task runs, or null for a task done by hand. */
  kind: z.string().min(1).nullable(),
  /** Part of the role turnaround the task takes. */
  share: z.number().positive().max(1),
  /** Ids of tasks listed earlier that must be done first. */
  after: z.array(z.string().min(1)),
});

/** Turnaround task list of airline flights (`src/data/turnarounds.json`, T63). */
export const turnaroundsSchema = z
  .strictObject({
    version: z.literal(1),
    note: z.string(),
    /** Weight of one turnaround in the running cleanliness and ground handling scores of the rating. */
    ratingWeight: z.number().positive().max(1),
    tasks: z.array(task).min(1).max(16),
  })
  .superRefine((d, ctx) => {
    const allIds = new Set<string>();
    for (let i = 0; i < d.tasks.length; i++) {
      const id = d.tasks[i].id;
      if (allIds.has(id)) ctx.addIssue({ code: 'custom', path: ['tasks', i, 'id'], message: `duplicate task id ${id}` });
      allIds.add(id);
    }
    const seenEarlier = new Set<string>();
    for (let i = 0; i < d.tasks.length; i++) {
      const t = d.tasks[i];
      if (t.kind !== null && !GSE_KINDS.has(t.kind)) {
        ctx.addIssue({ code: 'custom', path: ['tasks', i, 'kind'], message: `unknown gse kind ${t.kind}` });
      }
      for (let j = 0; j < t.after.length; j++) {
        const dep = t.after[j];
        if (!allIds.has(dep)) {
          ctx.addIssue({ code: 'custom', path: ['tasks', i, 'after', j], message: `unknown task id ${dep}` });
        } else if (!seenEarlier.has(dep)) {
          ctx.addIssue({ code: 'custom', path: ['tasks', i, 'after', j], message: `task ${t.id} depends on non-earlier task ${dep}` });
        }
      }
      seenEarlier.add(t.id);
    }
  });

export type TurnaroundsData = z.infer<typeof turnaroundsSchema>;
