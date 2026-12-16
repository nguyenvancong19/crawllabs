/**
 * Micro-batch queue for LLM extraction with leases (SAD 04 §4.3). A flush leases rows in one short
 * transaction, calls the LLM outside any transaction, then deletes what it finished. Rows of a
 * crashed worker become leasable again once the lease expires.
 */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";

export async function enqueueExtract(db: Executor, runId: number, evidenceId: number): Promise<void> {
  await db
    .insertInto("extract_pending")
    .values({ run_id: runId, evidence_id: evidenceId })
    .onConflict((oc) => oc.columns(["run_id", "evidence_id"]).doNothing())
    .execute();
}

/** Leases up to `limit` evidence ids of the run, oldest first; concurrent callers get disjoint sets. */
export async function leaseExtract(db: Executor, runId: number, limit: number, leaseS: number): Promise<number[]> {
  const { rows } = await sql<{ evidence_id: string }>`
    UPDATE extract_pending SET leased_until = now() + make_interval(secs => ${leaseS})
    WHERE (run_id, evidence_id) IN (
      SELECT run_id, evidence_id FROM extract_pending
      WHERE run_id = ${runId} AND (leased_until IS NULL OR leased_until < now())
      ORDER BY enqueued_at, evidence_id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING evidence_id
  `.execute(db);
  return rows.map((row) => Number(row.evidence_id)).sort((a, b) => a - b);
}

export async function completeExtract(db: Executor, runId: number, evidenceIds: readonly number[]): Promise<void> {
  if (evidenceIds.length === 0) return;
  await db
    .deleteFrom("extract_pending")
    .where("run_id", "=", String(runId))
    .where("evidence_id", "in", evidenceIds.map(String))
    .execute();
}

export async function countExtractPending(db: Executor, runId: number): Promise<number> {
  const row = await db
    .selectFrom("extract_pending")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("run_id", "=", String(runId))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

/**
 * Counts a failed extraction and frees the lease. Pages that reached `maxAttempts` are removed so the
 * run can finish without them; their ids are returned (they keep their rule claims).
 */
export async function failExtract(db: Executor, runId: number, evidenceIds: readonly number[], maxAttempts: number): Promise<number[]> {
  if (evidenceIds.length === 0) return [];
  // Two statements: modifying the same row twice in one statement (CTE + main query) is undefined.
  await db
    .updateTable("extract_pending")
    .set({ attempts: sql`attempts + 1`, leased_until: null })
    .where("run_id", "=", String(runId))
    .where("evidence_id", "in", evidenceIds.map(String))
    .execute();
  const rows = await db
    .deleteFrom("extract_pending")
    .where("run_id", "=", String(runId))
    .where("evidence_id", "in", evidenceIds.map(String))
    .where("attempts", ">=", maxAttempts)
    .returning("evidence_id")
    .execute();
  return rows.map((row) => Number(row.evidence_id)).sort((a, b) => a - b);
}

/** Drops every queued page of a run (its extraction job gave up); returns how many were dropped. */
export async function abandonRunExtract(db: Executor, runId: number): Promise<number> {
  const result = await db.deleteFrom("extract_pending").where("run_id", "=", String(runId)).executeTakeFirst();
  return Number(result.numDeletedRows);
}
