/**
 * Discovery log (SAD 04 §4.2, PL01 §11): one `query_log` row per (run, source, query) with its
 * current state, a `query_attempt` row per execution, `raw_hit` per URL found, and `raw_hit_query`
 * linking each hit to every query that produced it.
 */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";
import { appendRunEvent } from "./run-events.ts";
import { advanceExcelBatch } from "./excel-batch.ts";

export type QueryStatus = "pending" | "scheduled" | "running" | "ok" | "error" | "blocked" | "waiting_human" | "skipped";
export type AttemptStatus = "ok" | "error" | "blocked" | "waiting_human" | "skipped" | "rescheduled";
export type FetchStatus = "pending" | "fetched" | "skipped" | "blocked" | "error";

export interface NewQuery {
  readonly source: string;
  readonly text: string;
  readonly textSha256: string;
  readonly origin: "template" | "llm" | "extra" | "pack" | "manual";
}

export interface QueryLogRecord {
  readonly id: number;
  readonly runId: number;
  readonly source: string;
  readonly queryText: string;
  /** template | llm | extra | pack | manual */
  readonly origin?: string;
  readonly status: QueryStatus;
  readonly attempts: number;
  readonly checkpoint: Readonly<Record<string, unknown>> | null;
}

/** Inserts the frozen keyword set; returns ids of the rows created now (re-runs insert nothing). */
export async function insertQueries(db: Executor, runId: number, queries: readonly NewQuery[]): Promise<{ id: number; source: string }[]> {
  if (queries.length === 0) return [];
  const rows = await db
    .insertInto("query_log")
    .values(queries.map((q) => ({ run_id: runId, source: q.source, query_text: q.text, text_sha256: q.textSha256, origin: q.origin })))
    .onConflict((oc) => oc.columns(["run_id", "source", "text_sha256"]).doNothing())
    .returning(["id", "source"])
    .execute();
  return rows.map((row) => ({ id: Number(row.id), source: row.source }));
}

export async function getQueryLog(db: Executor, id: number): Promise<QueryLogRecord | null> {
  const row = await db.selectFrom("query_log").selectAll().where("id", "=", String(id)).executeTakeFirst();
  if (!row) return null;
  return {
    id: Number(row.id),
    runId: Number(row.run_id),
    source: row.source,
    queryText: row.query_text,
    origin: row.origin,
    status: row.status as QueryStatus,
    attempts: row.attempts,
    checkpoint: row.checkpoint as QueryLogRecord["checkpoint"],
  };
}

/** Merges keys into the checkpoint (e.g. DataForSEO task id) — written BEFORE the paid call returns. */
export async function patchCheckpoint(db: Executor, id: number, patch: Readonly<Record<string, unknown>>): Promise<void> {
  await db
    .updateTable("query_log")
    .set({ checkpoint: sql`coalesce(checkpoint, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb`, updated_at: sql`now()` })
    .where("id", "=", String(id))
    .execute();
}

async function queryEvent(db: Executor, row: { id: string; run_id: string; source: string; status: string; reason_code: string | null; reason_detail: string | null; attempts: number; result_count: number | null; last_ran_at: Date | null; next_attempt_at: Date | null }): Promise<void> {
  await appendRunEvent(db, Number(row.run_id), {
    type: "query.updated", run_id: Number(row.run_id), query_log_id: Number(row.id), source: row.source, status: row.status,
    reason_code: row.reason_code, reason_detail: row.reason_detail, attempts: row.attempts, result_count: row.result_count,
    last_ran_at: row.last_ran_at?.toISOString() ?? null, next_attempt_at: row.next_attempt_at?.toISOString() ?? null,
  });
}

export async function markQueryRunning(db: Executor, id: number, egress: string | null): Promise<void> {
  const row = await db.updateTable("query_log")
    .set({ status: "running", egress, reason_code: null, reason_detail: null, last_ran_at: sql`now()`, next_attempt_at: null, updated_at: sql`now()` })
    .where("id", "=", String(id)).where("status", "not in", ["ok", "error", "blocked", "skipped", "waiting_human"])
    .returningAll().executeTakeFirst();
  if (row) await queryEvent(db, row);
}

export interface QueryOutcome {
  readonly status: Exclude<QueryStatus, "pending" | "running">;
  readonly attempt: AttemptStatus;
  readonly reasonCode?: string | null;
  readonly reasonDetail?: string | null;
  readonly resultCount?: number | null;
  readonly nextAttemptAt?: Date | null;
  readonly startedAt: Date;
}

/** Waiting for capacity is scheduling, not another page attempt. Keep previously collected results. */
export async function deferQuery(db: Executor, id: number, input: { reasonDetail: string; reasonCode?: string; delayS: number }): Promise<void> {
  const row = await db.updateTable("query_log").set({
    status: "scheduled", reason_code: input.reasonCode ?? null, reason_detail: input.reasonDetail,
    next_attempt_at: new Date(Date.now() + input.delayS * 1_000), updated_at: sql`now()`,
    checkpoint: sql`coalesce(checkpoint, '{}'::jsonb) || jsonb_build_object('wait_count', coalesce((checkpoint->>'wait_count')::int, 0) + 1)`,
  }).where("id", "=", String(id)).where("status", "not in", ["ok", "error", "blocked", "skipped", "waiting_human"])
    .returningAll().executeTakeFirst();
  if (row) await queryEvent(db, row);
}

/** Records work actually performed; absent resultCount preserves the last collected result count. */
export async function finishQueryAttempt(db: Executor, id: number, outcome: QueryOutcome): Promise<void> {
  const row = await db.updateTable("query_log").set({
    status: outcome.status, reason_code: outcome.reasonCode ?? null, reason_detail: outcome.reasonDetail ?? null,
    ...(outcome.resultCount !== undefined && { result_count: outcome.resultCount }),
    next_attempt_at: outcome.nextAttemptAt ?? null, attempts: sql`attempts + 1`, updated_at: sql`now()`,
  }).where("id", "=", String(id)).where("status", "not in", ["ok", "error", "blocked", "skipped"])
    .returningAll().executeTakeFirst();
  if (!row) return;
  await db.insertInto("query_attempt").values({
    query_log_id: id, attempt_no: row.attempts, status: outcome.attempt, reason_code: row.reason_code,
    reason_detail: row.reason_detail, result_count: row.result_count, egress: row.egress,
    started_at: outcome.startedAt, finished_at: new Date(),
  }).execute();
  await queryEvent(db, row);
  if (["ok", "error", "blocked", "skipped"].includes(row.status)) await advanceExcelBatch(db, Number(row.run_id));
}

export interface NewHit {
  readonly source: string;
  readonly url: string;
  readonly urlSha256: string;
  readonly title?: string | null;
  readonly snippet?: string | null;
  readonly rank?: number | null;
  readonly externalId?: string | null;
}

/** Upserts a hit (best rank wins) and links it to the query; `created` is true for a new URL in the run. */
export async function upsertHit(db: Executor, runId: number, hit: NewHit, queryLogId: number | null): Promise<{ id: number; created: boolean }> {
  const row = await db
    .insertInto("raw_hit")
    .values({
      run_id: runId,
      source: hit.source,
      url: hit.url,
      url_sha256: hit.urlSha256,
      title: hit.title ?? null,
      snippet: hit.snippet ?? null,
      best_rank: hit.rank ?? null,
      external_id: hit.externalId ?? null,
    })
    .onConflict((oc) =>
      oc.columns(["run_id", "source", "url_sha256"]).doUpdateSet({
        best_rank: sql`least(raw_hit.best_rank, excluded.best_rank)`,
        title: sql`coalesce(raw_hit.title, excluded.title)`,
        snippet: sql`coalesce(raw_hit.snippet, excluded.snippet)`,
      }),
    )
    .returning(["id", sql<boolean>`(xmax = 0)`.as("created")])
    .executeTakeFirstOrThrow();
  const id = Number(row.id);
  if (queryLogId !== null) {
    await db
      .insertInto("raw_hit_query")
      .values({ raw_hit_id: id, query_log_id: queryLogId, rank: hit.rank ?? null })
      .onConflict((oc) => oc.columns(["raw_hit_id", "query_log_id"]).doNothing())
      .execute();
  }
  return { id, created: row.created };
}

export interface HitRecord {
  readonly id: number;
  readonly runId: number;
  readonly source: string;
  readonly url: string;
  readonly fetchStatus: FetchStatus;
}

export async function getHit(db: Executor, id: number): Promise<HitRecord | null> {
  const row = await db.selectFrom("raw_hit").select(["id", "run_id", "source", "url", "fetch_status"]).where("id", "=", String(id)).executeTakeFirst();
  return row ? { id: Number(row.id), runId: Number(row.run_id), source: row.source, url: row.url, fetchStatus: row.fetch_status as FetchStatus } : null;
}

export async function setHitStatus(db: Executor, id: number, status: FetchStatus): Promise<void> {
  await db.updateTable("raw_hit").set({ fetch_status: status }).where("id", "=", String(id)).execute();
}

/** Pages already fetched or queued for a domain in this run (caps sub-pages per site). */
export async function countDomainEvidence(db: Executor, runId: number, domain: string): Promise<number> {
  const row = await db
    .selectFrom("evidence")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("run_id", "=", String(runId))
    .where("domain", "=", domain)
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/**
 * Ends every open query of one source in a run with the same reason (the provider account is
 * unusable); their queued jobs then exit on the terminal status. Returns how many were closed.
 */
export async function failOpenQueries(db: Executor, runId: number, source: string, reasonDetail: string): Promise<number> {
  const rows = await db
    .updateTable("query_log")
    .set({ status: "error", reason_code: "PROVIDER_ERROR", reason_detail: reasonDetail, next_attempt_at: null, updated_at: sql`now()` })
    .where("run_id", "=", String(runId))
    .where("source", "=", source)
    .where("status", "in", ["pending", "scheduled", "running"])
    .returningAll()
    .execute();
  for (const row of rows) await queryEvent(db, row);
  return rows.length;
}

/**
 * Skips the queries of a run that were never sent to the provider (a spent budget cannot pay for
 * them). A query already submitted keeps its paid task and is still collected. Returns how many.
 */
export async function skipUnsentQueries(db: Executor, runId: number, sources: readonly string[], reasonCode: string, reasonDetail: string): Promise<number> {
  if (sources.length === 0) return 0;
  const rows = await db
    .updateTable("query_log")
    .set({ status: "skipped", reason_code: reasonCode, reason_detail: reasonDetail, next_attempt_at: null, updated_at: sql`now()` })
    .where("run_id", "=", String(runId))
    .where("source", "in", [...sources])
    .where("status", "in", ["pending", "scheduled"])
    .where(sql<boolean>`coalesce(checkpoint->>'task_id', '') = ''`)
    .returningAll()
    .execute();
  for (const row of rows) await queryEvent(db, row);
  return rows.length;
}

/** Frozen queries of a source that has no worker on this deployment yet. */
export async function skipQueries(db: Executor, ids: readonly number[], reasonDetail: string): Promise<void> {
  if (ids.length === 0) return;
  const rows = await db
    .updateTable("query_log")
    .set({ status: "skipped", reason_detail: reasonDetail, updated_at: sql`now()` })
    .where("id", "in", ids.map(String))
    .where("status", "in", ["pending", "scheduled", "running"])
    .returningAll()
    .execute();
  for (const row of rows) await queryEvent(db, row);
}
