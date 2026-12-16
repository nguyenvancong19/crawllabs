import { z } from "zod";

/** `active` (default) = open + claimed; `all` = no status filter. */
export const TASK_FILTERS = ["active", "all", "open", "claimed", "done", "expired", "cancelled"] as const;
export type TaskFilter = (typeof TASK_FILTERS)[number];

export const humanTasksSearchSchema = z.object({
  status: z.enum(TASK_FILTERS).optional().catch(undefined),
});
