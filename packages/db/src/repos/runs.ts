import { getSerpProgress, type SerpProgress } from "./serp-quota.ts";
/** Runs (SAD 04 §4.1): creation with pinned config versions, status transitions, progress counters. */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";
import { activeConfigIds, type ConfigKind } from "./configs.ts";
import { appendRunEvent } from "./run-events.ts";

export type RunStatus = "draft" | "queued" | "running" | "partial" | "completed" | "completed_with_pending" | "failed" | "cancelled";

export interface RunRecord {
  readonly criteria?: Readonly<Record<string, unknown>>;
  readonly id: number;
  readonly status: RunStatus;
  readonly mode: "realtime" | "batch";
  readonly brandKeys: readonly string[];
  readonly cityKey: string;
  readonly supplierTypes: readonly string[];
  readonly extraKeywords: readonly string[];
  readonly sources: readonly string[];
  readonly configVersions: Readonly<Partial<Record<ConfigKind, number>>>;
  readonly keywordSetSha256: string | null;
  readonly referenceListId: number | null;
  readonly startedAt: Date | null;
  readonly createdAt: Date;
  readonly finishedAt: Date | null;
}

export interface CreateRunInput {
  readonly brandKeys: readonly string[];
  readonly cityKey: string;
  readonly supplierTypes: readonly string[];
  readonly extraKeywords?: readonly string[];
  readonly sources: readonly string[];
  readonly mode?: "realtime" | "batch";
  readonly criteria?: Readonly<Record<string, unknown>>;
  readonly configOverrides?: Readonly<Partial<Record<ConfigKind, number>>>;
  readonly createdBy?: number | null;
}

/**
 * Creates a `queued` run pinned to the active config versions (with per-kind overrides) and to the
 * active reference list, so "new supplier" keeps meaning "not on the list used for this run".
 */
export async function createRun(db: Executor, input: CreateRunInput): Promise<number> {
  const versions = { ...(await activeConfigIds(db)), ...input.configOverrides };
  const row = await db
    .insertInto("run")
    .values({
      brand_keys: [...input.brandKeys],
      city_key: input.cityKey,
      supplier_types: [...input.supplierTypes],
      extra_keywords: [...(input.extraKeywords ?? [])],
      sources: [...input.sources],
      mode: input.mode ?? "realtime",
      criteria: JSON.stringify(input.criteria ?? {}),
      config_versions: JSON.stringify(versions),
      created_by: input.createdBy ?? null,
      reference_list_id: sql<string | null>`(SELECT id FROM reference_list WHERE is_active AND created_by = ${input.createdBy ?? null})`,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return Number(row.id);
}

export async function getRun(db: Executor, runId: number): Promise<RunRecord | null> {
  const row = await db.selectFrom("run").selectAll().where("id", "=", String(runId)).executeTakeFirst();
  if (!row) return null;
  return {
    id: Number(row.id),
    criteria: row.criteria as Readonly<Record<string, unknown>>,
    status: row.status as RunStatus,
    mode: row.mode as RunRecord["mode"],
    brandKeys: row.brand_keys,
    cityKey: row.city_key,
    supplierTypes: row.supplier_types,
    extraKeywords: row.extra_keywords,
    sources: row.sources,
    configVersions: row.config_versions as RunRecord["configVersions"],
    keywordSetSha256: row.keyword_set_sha256,
    referenceListId: row.reference_list_id === null ? null : Number(row.reference_list_id),
    startedAt: row.started_at,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

/** queued → running, once; returns false when the run was not queued (already started, cancelled…). */
export async function startRun(db: Executor, runId: number, keywordSetSha256: string): Promise<boolean> {
  const result = await db
    .updateTable("run")
    .set({ status: "running", started_at: sql`now()`, keyword_set_sha256: keywordSetSha256 })
    .where("id", "=", String(runId))
    .where("status", "=", "queued")
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return false;
  await appendRunEvent(db, runId, { type: "run.status_changed", run_id: runId, status: "running" });
  return true;
}

export async function failRun(db: Executor, runId: number, reason: string): Promise<void> {
  await db
    .updateTable("run")
    .set({ status: "failed", failure_reason: reason, finished_at: sql`now()` })
    .where("id", "=", String(runId))
    .where("status", "in", ["queued", "running", "partial"])
    .execute();
  await appendRunEvent(db, runId, { type: "run.status_changed", run_id: runId, status: "failed", failure_reason: reason });
}

/**
 * failed → running, so a recompute after a fix can finish the run (only recompute/finalize fail
 * runs, and both are deterministic over the stored claims). Returns whether the run was reopened.
 */
export async function reopenFailedRun(db: Executor, runId: number): Promise<boolean> {
  const result = await db
    .updateTable("run")
    .set({ status: "running", failure_reason: null, finished_at: null })
    .where("id", "=", String(runId))
    .where("status", "=", "failed")
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return false;
  await appendRunEvent(db, runId, { type: "run.status_changed", run_id: runId, status: "running" });
  return true;
}

export interface RunProgress {
  readonly serp?: SerpProgress;
  readonly queries: { total: number; ok: number; error: number; blocked: number; waiting: number; pending: number; running: number; skipped: number };
  readonly hits: number;
  readonly evidence: number;
  readonly claims: number;
}

/** Recomputes `run.progress` from the tables (cheap, indexed) and emits `run.progress`. */
export async function refreshRunProgress(db: Executor, runId: number): Promise<RunProgress> {
  const { rows } = await sql<{
    total: string;
    ok: string;
    error: string;
    blocked: string;
    waiting: string;
    pending: string;
    running: string;
    skipped: string;
    hits: string;
    evidence: string;
    claims: string;
  }>`
    SELECT
      count(*) AS total,
      count(*) FILTER (WHERE status = 'ok') AS ok,
      count(*) FILTER (WHERE status = 'error') AS error,
      count(*) FILTER (WHERE status = 'blocked') AS blocked,
      count(*) FILTER (WHERE status = 'waiting_human') AS waiting,
      count(*) FILTER (WHERE status = 'pending' OR (status = 'scheduled' AND last_ran_at IS NULL)) AS pending,
      count(*) FILTER (WHERE status = 'running' OR (status = 'scheduled' AND last_ran_at IS NOT NULL)) AS running,
      count(*) FILTER (WHERE status = 'skipped') AS skipped,
      (SELECT count(*) FROM raw_hit WHERE run_id = ${runId}) AS hits,
      (SELECT count(*) FROM evidence WHERE run_id = ${runId}) AS evidence,
      (SELECT count(*) FROM claim c JOIN evidence e ON e.id = c.evidence_id WHERE e.run_id = ${runId}) AS claims
    FROM query_log WHERE run_id = ${runId}
  `.execute(db);
  const r = rows[0]!;
  const serp = await getSerpProgress(db, runId);
  const progress: RunProgress = {
    ...(serp && { serp }),
    queries: { total: +r.total, ok: +r.ok, error: +r.error, blocked: +r.blocked, waiting: +r.waiting, pending: +r.pending, running: +r.running, skipped: +r.skipped },
    hits: +r.hits,
    evidence: +r.evidence,
    claims: +r.claims,
  };
  await db
    .updateTable("run")
    .set({ progress: sql`progress || ${JSON.stringify(progress)}::jsonb` })
    .where("id", "=", String(runId))
    .execute();
  await appendRunEvent(db, runId, { type: "run.progress", run_id: runId, progress });
  return progress;
}
