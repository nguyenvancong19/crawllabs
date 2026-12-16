/**
 * LLM call log and response cache (SAD 06 §6.3). `cache_key` is unique: an `ok` row is the cached
 * answer and is never overwritten; failed attempts are overwritten by later ones.
 */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";

export type LlmCallStatus = "ok" | "invalid" | "error";

export interface LlmCallRecord {
  readonly cacheKey: string;
  readonly task: "keyword_variants" | "extract" | "classify";
  readonly provider: string;
  readonly model: string;
  readonly promptVer: string;
  readonly schemaVer: string;
  readonly inputSha256: string;
  readonly status: LlmCallStatus;
  readonly response: unknown;
  readonly droppedFields: readonly string[] | null;
  readonly error: string | null;
  readonly tokensIn: number | null;
  readonly tokensOut: number | null;
  readonly costUsd: number | null;
  readonly latencyMs: number | null;
  readonly runId: number | null;
}

export interface CachedCall {
  readonly id: number;
  readonly response: unknown;
  readonly droppedFields: readonly string[];
}

export async function findCachedCall(db: Executor, cacheKey: string): Promise<CachedCall | null> {
  const row = await db
    .selectFrom("llm_call")
    .select(["id", "response", "dropped_fields"])
    .where("cache_key", "=", cacheKey)
    .where("status", "=", "ok")
    .executeTakeFirst();
  if (!row) return null;
  const dropped = Array.isArray(row.dropped_fields) ? row.dropped_fields.map(String) : [];
  return { id: Number(row.id), response: row.response, droppedFields: dropped };
}

export async function saveCall(db: Executor, call: LlmCallRecord): Promise<number> {
  const values = {
    cache_key: call.cacheKey,
    task: call.task,
    provider: call.provider,
    model: call.model,
    prompt_ver: call.promptVer,
    schema_ver: call.schemaVer,
    input_sha256: call.inputSha256,
    status: call.status,
    response: call.response === undefined ? null : JSON.stringify(call.response),
    dropped_fields: call.droppedFields ? JSON.stringify(call.droppedFields) : null,
    error: call.error,
    tokens_in: call.tokensIn,
    tokens_out: call.tokensOut,
    cost_usd: call.costUsd,
    latency_ms: call.latencyMs,
    first_run_id: call.runId,
  };
  // On retry of a failed key, refresh the attempt but keep the run that first asked for it.
  const update = Object.fromEntries(Object.entries(values).filter(([column]) => column !== "first_run_id" && column !== "cache_key"));
  const row = await db
    .insertInto("llm_call")
    .values(values)
    .onConflict((oc) => oc.column("cache_key").doUpdateSet(update).where("llm_call.status", "<>", "ok"))
    .returning("id")
    .executeTakeFirst();
  if (row) return Number(row.id);
  // The key already holds an `ok` answer (a parallel worker won); keep it.
  const existing = await db.selectFrom("llm_call").select("id").where("cache_key", "=", call.cacheKey).executeTakeFirstOrThrow();
  return Number(existing.id);
}

export async function setDroppedFields(db: Executor, id: number, dropped: readonly string[]): Promise<void> {
  await db
    .updateTable("llm_call")
    .set({ dropped_fields: sql`${JSON.stringify(dropped)}::jsonb` })
    .where("id", "=", String(id))
    .execute();
}
