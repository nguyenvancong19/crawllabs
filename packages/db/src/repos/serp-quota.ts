/** Run-row locking serializes slot reservations and raw URL admission across worker processes. */
import { allocateSerpSlots, readSerpLimits, type SerpLimits } from "@sourcinghub/core";
import type { Db, Executor } from "../kysely.ts";
import { upsertHit, type NewHit, patchCheckpoint } from "./discovery.ts";

const SOURCES = ["baidu", "bing_cn"];
const terminal = new Set(["ok", "error", "blocked", "skipped"]);
export interface SerpCheckpoint {
  raw_serp_slots?: number; raw_serp_done?: boolean; raw_serp_count?: number;
  raw_serp_exclusion_counts?: Record<string, number>;
  raw_serp_kept?: number; raw_serp_duplicates?: number; raw_serp_excluded?: number; raw_serp_received?: number;
  raw_serp_overflow?: number;
}
const cp = (value: unknown): SerpCheckpoint => (value ?? {}) as SerpCheckpoint;
export async function lockSerpRun(db: Executor, runId: number): Promise<void> {
  await db.selectFrom("run").select("id").where("id", "=", String(runId)).forUpdate().executeTakeFirstOrThrow();
}
async function rows(db: Executor, runId: number) {
  return db.selectFrom("query_log").select(["id", "status", "checkpoint"]).where("run_id", "=", String(runId)).where("source", "in", SOURCES).execute();
}
export async function reserveSerpSlots(db: Db, runId: number, queryId: number, limits: SerpLimits, depth: number): Promise<{ status: "ready" | "wait" | "full" | "done"; slots: number; kept: number }> {
  return db.transaction().execute(async tx => {
    await lockSerpRun(tx, runId);
    const all = await rows(tx, runId);
    const ownCheckpoint = all.find(q => Number(q.id) === queryId)?.checkpoint;
    const own = cp(ownCheckpoint);
    if (own.raw_serp_done) return { status: "done", slots: 0, kept: own.raw_serp_kept ?? 0 };
    // Slots already granted, or a task DataForSEO already billed: collect it even if others filled the quota.
    const paidTask = typeof (ownCheckpoint as { task_id?: unknown } | null)?.task_id === "string";
    if (own.raw_serp_slots || paidTask) return { status: "ready", slots: own.raw_serp_slots ?? depth, kept: 0 };
    const used = all.reduce((sum,q) => sum + (cp(q.checkpoint)[limits.quota_basis === "unique" ? "raw_serp_kept" : "raw_serp_count"] ?? 0), 0);
    if (used >= limits.max_raw_urls) return { status: "full", slots: 0, kept: 0 };
    const reserved = all.reduce((sum,q) => sum + (!terminal.has(q.status) && !cp(q.checkpoint).raw_serp_done ? cp(q.checkpoint).raw_serp_slots ?? 0 : 0), 0);
    const available = Math.max(0, limits.max_raw_urls - used - reserved);
    if (!available) return { status: reserved ? "wait" : "full", slots: 0, kept: 0 };
    const waiting = all.filter(q => !terminal.has(q.status) && !cp(q.checkpoint).raw_serp_slots && !cp(q.checkpoint).raw_serp_done).length;
    const slots = allocateSerpSlots(available, waiting, depth, limits.allocation);
    await patchCheckpoint(tx, queryId, { raw_serp_slots: slots });
    return { status: "ready", slots, kept: 0 };
  });
}
/** Call inside the same locked transaction that inserts raw hits and queues fetches. */
export async function rawSerpAllowance(db: Executor, runId: number, queryId: number, limits: SerpLimits): Promise<{ count: number; previous: SerpCheckpoint }> {
  await lockSerpRun(db, runId);
  const all = await rows(db, runId);
  const previous = cp(all.find(q => Number(q.id) === queryId)?.checkpoint);
  const used = all.reduce((sum,q) => sum + (cp(q.checkpoint)[limits.quota_basis === "unique" ? "raw_serp_kept" : "raw_serp_count"] ?? 0), 0);
  return { previous, count: Math.min(previous.raw_serp_slots ?? 0, Math.max(0, limits.max_raw_urls - used)) };
}
export interface SerpProgress { raw_urls: number; max_raw_urls: number; kept_urls: number; duplicate_urls: number; excluded_urls: number; received_urls: number; exclusion_reasons?: Record<string, number>; quota_basis?: "raw" | "unique"; overflow_urls?: number }
export async function getSerpProgress(db: Executor, runId: number, criteria?: Readonly<Record<string, unknown>>): Promise<SerpProgress | undefined> {
  const input = criteria ?? (await db.selectFrom("run").select("criteria").where("id", "=", String(runId)).executeTakeFirst())?.criteria as Record<string, unknown> | undefined;
  const limits = readSerpLimits(input ?? {});
  if (!limits) return undefined;
  const all = await rows(db, runId);
  const reasons: Record<string, number> = {};
  for (const q of all) for (const [reason, count] of Object.entries(cp(q.checkpoint).raw_serp_exclusion_counts ?? {})) reasons[reason] = (reasons[reason] ?? 0) + count;
  const sum = (key: keyof SerpCheckpoint) => all.reduce((n,q) => n + Number(cp(q.checkpoint)[key] ?? 0), 0);
  return { ...(Object.keys(reasons).length && { exclusion_reasons: reasons }), quota_basis: limits.quota_basis ?? "raw", overflow_urls: sum("raw_serp_overflow"), max_raw_urls: limits.max_raw_urls, raw_urls: sum("raw_serp_count"), kept_urls: sum("raw_serp_kept"), duplicate_urls: sum("raw_serp_duplicates"), excluded_urls: sum("raw_serp_excluded"), received_urls: sum("raw_serp_received") };
}

/** Called under lockSerpRun: one web URL shared by Bing/Baidu is fetched once but linked to both queries. */
export async function upsertSerpHit(db: Executor, runId: number, hit: NewHit, queryId: number, allowNew = true) {
  const previous = await db.selectFrom("raw_hit").select("source").where("run_id", "=", String(runId))
    .where("url_sha256", "=", hit.urlSha256).where("source", "in", SOURCES).orderBy("id").limit(1).executeTakeFirst();
  // At capacity we still preserve provenance for duplicates, but never insert another new URL.
  if (!previous && !allowNew) return null;
  return upsertHit(db, runId, { ...hit, source: previous?.source ?? hit.source }, queryId);
}
