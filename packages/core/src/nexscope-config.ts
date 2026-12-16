import { z } from "zod";

/** Per-run opt-in. Absence always retains the existing browser workflow. */
export const nexscopeRunSchema = z.strictObject({
  provider: z.literal("nexscope"),
  page_size: z.int().min(10).max(100).default(20),
  max_pages_per_query: z.int().min(1).max(20).default(1),
  max_queries: z.int().min(1).max(100).default(3),
  max_shops_per_query: z.int().min(1).max(1000).default(30),
  // Accepted only for old saved runs; no longer used as limits.
  max_requests: z.int().min(1).max(100).optional(),
  max_shops: z.int().min(1).max(1000).default(100),
  max_credits: z.number().min(25).max(2500).optional(),
  enrich: z.boolean().default(true),
});
export type NexscopeRunOptions = z.infer<typeof nexscopeRunSchema>;
export function nexscopeOptions(criteria: Readonly<Record<string, unknown>>): NexscopeRunOptions | null {
  return criteria.alibaba1688_api == null ? null : nexscopeRunSchema.parse(criteria.alibaba1688_api);
}
/** User id comes from the authenticated principal / persisted run, never the request body. */
export const nexscopeSecretName = (userId: number | string) => `nexscope:user:${userId}`;

/** Apply only to Nexscope queries; never truncate Baidu/Bing or browser-only runs. */
export function limitNexscopeQueries<T extends { source: string }>(
  queries: readonly T[], criteria: Readonly<Record<string, unknown>>,
): T[] {
  const options = nexscopeOptions(criteria);
  if (!options) return [...queries];
  let count = 0;
  return queries.filter(query => query.source !== "alibaba1688" || ++count <= options.max_queries);
}
