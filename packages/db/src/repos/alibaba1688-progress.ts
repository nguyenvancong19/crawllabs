import { sql } from "kysely";
/** Whole-run progress: each keyword has equal weight; a search and each known URL are work units. */
import type { Executor } from "../kysely.ts";

interface QueryWork {
  status: string;
  checkpoint: unknown;
}
export interface Alibaba1688Progress {
  total_urls: number;
  processed_urls: number;
  fetched_urls: number;
  skipped_urls: number;
  error_urls: number;
  shops: number;
  nexscope?: { requests: number; reserved_credits: number; pages: number; products: number; duplicates: number; excluded: number; unresolved: number; uncertain: number; overflow: number; credits: number; unknown_credit_calls: number };
}

const FINAL = new Set(["ok", "error", "blocked", "skipped"]);
const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];

export function summarize1688Work(queries: readonly QueryWork[]): { partial: number; shops: number } {
  let partial = 0;
  const shops = new Set<string>();
  for (const query of queries) {
    const state = object(query.checkpoint);
    for (const shop of strings(state.collected_shops)) shops.add(shop);
    if (FINAL.has(query.status) || state.searched !== true) continue;
    const total = strings(state.urls).length;
    const index = typeof state.index === "number" && Number.isFinite(state.index) ? Math.max(0, Math.min(total, Math.floor(state.index))) : 0;
    partial += (1 + index) / (1 + total);
  }
  return { partial, shops: shops.size };
}

export async function get1688Progress(db: Executor, runId: number): Promise<{ partial: number; urls: Alibaba1688Progress }> {
  const [queries, counts] = await Promise.all([
    db.selectFrom("query_log").select(["status", "checkpoint"]).where("run_id", "=", String(runId)).where("source", "=", "alibaba1688").execute(),
    db.selectFrom("raw_hit").select(["fetch_status", eb => eb.fn.countAll<string>().as("n")]).where("run_id", "=", String(runId)).where("source", "=", "alibaba1688").groupBy("fetch_status").execute(),
  ]);
  const work = summarize1688Work(queries);
  const api = queries.map(q => object(object(q.checkpoint).nexscope)).filter(v => Object.keys(v).length);
  const metrics = { requests: 0, reserved_credits: 0, pages: 0, products: 0, duplicates: 0, excluded: 0, unresolved: 0, uncertain: 0, overflow: 0, credits: 0, unknown_credit_calls: 0 };
  for (const row of api) for (const key of Object.keys(metrics) as Array<keyof typeof metrics>) metrics[key] += Number(row[key] ?? 0);
  const receipts = api.length ? await sql<{ requests: number; reserved: string; reported: string; unknown: number }>`SELECT count(*)::int AS requests,
    coalesce(sum(greatest(reserved_credits,coalesce(reported_credits,0))),0)::text AS reserved,
    coalesce(sum(reported_credits),0)::text AS reported,
    count(*) FILTER (WHERE reported_credits IS NULL)::int AS unknown
    FROM nexscope_request WHERE run_id=${runId}`.execute(db) : { rows: [{ requests: 0, reserved: "0", reported: "0", unknown: 0 }] };
  const stats = receipts.rows[0]!;
  metrics.requests = stats.requests; metrics.reserved_credits = Number(stats.reserved);
  metrics.credits = Number(stats.reported); metrics.unknown_credit_calls = stats.unknown;
  const byStatus = Object.fromEntries(counts.map(row => [row.fetch_status, Number(row.n)]));
  const fetched = byStatus.fetched ?? 0, skipped = byStatus.skipped ?? 0, errors = (byStatus.error ?? 0) + (byStatus.blocked ?? 0);
  return { partial: work.partial, urls: { ...(api.length || stats.requests ? { nexscope: metrics } : {}), total_urls: counts.reduce((n, row) => n + Number(row.n), 0), processed_urls: fetched + skipped + errors, fetched_urls: fetched, skipped_urls: skipped, error_urls: errors, shops: work.shops } };
}
