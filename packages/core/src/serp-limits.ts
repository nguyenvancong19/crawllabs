import { z } from "zod";

/** Results per SERP query unless chosen otherwise: each 10 results is billed (est_cost_usd). */
export const DEFAULT_SERP_DEPTH = 100;

export const serpLimitsSchema = z.object({
  max_raw_urls: z.int().min(10).max(50000).default(1400),
  depth_per_query: z.int().min(10).max(700).default(DEFAULT_SERP_DEPTH),
  depth_by_source: z.object({ baidu: z.int().min(10).max(700), bing_cn: z.int().min(10).max(700) }).optional(),
  allocation: z.enum(["per_query", "balanced"]).optional(),
  quota_basis: z.enum(["raw", "unique"]).optional(),
});
export type SerpLimits = z.infer<typeof serpLimitsSchema>;
export const LIMITED_SERP_SOURCES = ["baidu", "bing_cn"] as const;
export function readSerpLimits(criteria: Readonly<Record<string, unknown>>): SerpLimits | null {
  if (!criteria.serp_limits) return null; // runs created before this release keep their existing limits
  const parsed = serpLimitsSchema.safeParse(criteria.serp_limits);
  return parsed.success ? parsed.data : null;
}
export function serpDepth(requested: number, mode: "standard" | "live"): number {
  return Math.max(10, Math.min(mode === "live" ? 200 : 700, Math.floor(requested)));
}
/** Requested depth for this engine; the API mode's real ceiling still applies. */
export function sourceSerpDepth(limits: SerpLimits, source: string, mode: "standard" | "live"): number {
  const requested = source === "baidu" || source === "bing_cn" ? limits.depth_by_source?.[source] ?? limits.depth_per_query : limits.depth_per_query;
  return serpDepth(requested, mode);
}
/** New requests take their selected depth. Older runs retain the balanced allocation. */
export function allocateSerpSlots(available: number, waiting: number, depth: number, allocation?: "per_query" | "balanced"): number {
  return allocation === "per_query" ? Math.max(0, Math.min(available, depth)) : fairSerpSlots(available, waiting, depth);
}
/** Spread capacity across queries instead of spending the entire run on one broad keyword. */
export function fairSerpSlots(available: number, unallocatedQueries: number, depth: number): number {
  return Math.max(0, Math.min(available, depth, Math.max(10, Math.ceil(available / Math.max(1, unallocatedQueries)))));
}
