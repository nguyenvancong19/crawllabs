import { z } from "zod";

export const RUN_TABS = ["short", "long", "outside", "queries", "snapshots", "exports"] as const;
export type RunTab = (typeof RUN_TABS)[number];

const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);

/** URL state of the run detail page: active tab, open supplier sheet and table filters. */
export const runDetailSearchSchema = z.object({
  tab: optional(z.enum(RUN_TABS)),
  supplier: optional(z.coerce.number().int().positive()),
  q: optional(z.string().max(200)),
  type: optional(z.string().max(40)),
  flag: optional(z.enum(["critical", "warning", "check", "note"])),
  verification: optional(z.enum(["verified", "cross_checked", "unverified", "conflict"])),
  is_new: optional(z.boolean()),
  sort: optional(z.enum(["-score", "score", "rank", "name", "group"])),
  group: optional(z.enum(["A", "B", "C", "D"])),
  follow_up: optional(z.enum(["need_contact", "need_check", "ready"])),
  snapshot: optional(z.string().regex(/^\d+$/)),
  qsource: optional(z.string().max(40)),
  qstatus: optional(z.enum(["pending", "scheduled", "running", "ok", "error", "blocked", "waiting_human", "skipped"])),
});

export type RunDetailSearch = z.infer<typeof runDetailSearchSchema>;
