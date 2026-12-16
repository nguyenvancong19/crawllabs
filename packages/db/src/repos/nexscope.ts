import { sql } from "kysely";
import type { Db, Executor } from "../kysely.ts";

export interface NexscopeReceipt { id: string; status: string; payload: unknown; error_code: string | null }
export type NexscopeReservation = { kind: "ready"; id: number } | { kind: "wait" } | { kind: "stop"; reason: string } | { kind: "existing"; receipt: NexscopeReceipt };

/** Keep per-key concurrency and durable receipts, without local credit/day budgets. */
export async function reserveNexscope(db: Db, input: {
  runId: number; queryId: number; page: number; credentialHash: string;
  maxQueries: number; maxShops: number;
}): Promise<NexscopeReservation> {
  return db.transaction().execute(async tx => {
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`nexscope:${input.credentialHash}`}, 0))`.execute(tx);
    const existing = await sql<NexscopeReceipt>`SELECT id, status, payload, error_code FROM nexscope_request WHERE query_log_id=${input.queryId} AND page=${input.page}`.execute(tx);
    if (existing.rows[0]) {
      const receipt = existing.rows[0];
      if (receipt.status === "calling") {
        const stale = await sql`UPDATE nexscope_request SET status='uncertain', error_code='AMBIGUOUS_SUBMIT', finished_at=now()
          WHERE id=${receipt.id} AND created_at < now()-interval '2 minutes' RETURNING id`.execute(tx);
        if (!stale.rows.length) return { kind: "wait" };
        return { kind: "stop", reason: "AMBIGUOUS_SUBMIT" };
      }
      return { kind: "existing", receipt };
    }
    const activeRun = await tx.selectFrom("run").select("status").where("id", "=", String(input.runId)).forUpdate().executeTakeFirst();
    if (!activeRun || !["running", "partial"].includes(activeRun.status)) return { kind: "stop", reason: "CANCELLED" };
    const totals = await sql<{ queries: number; seen: boolean; unsafe: boolean }>`
      SELECT
        count(DISTINCT query_log_id)::int AS queries,
        coalesce(bool_or(query_log_id = ${input.queryId}), false) AS seen,
        coalesce(bool_or(status IN ('failed', 'uncertain')), false) AS unsafe
      FROM nexscope_request WHERE run_id = ${input.runId}
    `.execute(tx);
    const total = totals.rows[0]!;
    if (total.unsafe) return { kind: "stop", reason: "AMBIGUOUS_SUBMIT" };
    if (!total.seen && total.queries >= input.maxQueries) {
      return { kind: "stop", reason: "URL_QUOTA_REACHED" };
    }
    const shops = await sql<{ n: number }>`
      SELECT count(DISTINCT split_part(url, '/', 3))::int AS n
      FROM raw_hit WHERE run_id=${input.runId} AND source='alibaba1688'
        AND url NOT LIKE 'https://detail.1688.com/%'
    `.execute(tx);
    if (shops.rows[0]!.n >= input.maxShops) return { kind: "stop", reason: "URL_QUOTA_REACHED" };
    const account = await sql<{ busy: boolean }>`SELECT
      coalesce(bool_or(
        (status='calling' AND created_at > now()-interval '2 minutes')
        OR created_at > now()-interval '2 seconds'
      ), false) AS busy
      FROM nexscope_request WHERE credential_hash=${input.credentialHash}
    `.execute(tx);
    if (account.rows[0]!.busy) return { kind: "wait" };
    const inserted = await sql<{ id: string }>`INSERT INTO nexscope_request(run_id,query_log_id,page,credential_hash,status,reserved_credits)
      VALUES(${input.runId},${input.queryId},${input.page},${input.credentialHash},'calling',0) RETURNING id`.execute(tx);
    return { kind: "ready", id: Number(inserted.rows[0]!.id) };
  });
}

export async function receiveNexscope(db: Executor, id: number, payload: unknown, credits: number | null) {
  const result = await sql`UPDATE nexscope_request SET status='received', payload=${JSON.stringify(payload)}::jsonb,
    reported_credits=${credits},finished_at=now() WHERE id=${id} AND status='calling' RETURNING id`.execute(db);
  return result.rows.length === 1;
}
export async function failNexscope(db: Executor, id: number, code: string) {
  await sql`UPDATE nexscope_request SET status='uncertain',error_code=${code},finished_at=now() WHERE id=${id} AND status='calling'`.execute(db);
}
/** Must be called in the same transaction as evidence, checkpoint and new jobs. */
export async function lockNexscopeReceipt(db: Executor, id: number): Promise<NexscopeReceipt | null> {
  return (await sql<NexscopeReceipt>`SELECT id,status,payload,error_code FROM nexscope_request WHERE id=${id} FOR UPDATE`.execute(db)).rows[0] ?? null;
}
export async function appliedNexscope(db: Executor, id: number) {
  await sql`UPDATE nexscope_request SET status='applied' WHERE id=${id} AND status='received'`.execute(db);
}
