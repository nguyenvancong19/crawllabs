import { sql } from "kysely";
import type { Executor } from "../kysely.ts";
import { addJob } from "./jobs.ts";

/** Slots limit discovery, not the downstream fetch/extract backlog.
 * Queued earlier rows reserve slots, so concurrent workers cannot over-admit discovery. */
export async function excelBatchMustWait(db: Executor, runId: number): Promise<boolean> {
  const result = await sql<{ waiting: boolean }>`
    SELECT count(*) >= (r.criteria->'excel_batch'->>'max_concurrent')::int AS waiting
    FROM run r JOIN run earlier ON earlier.created_by = r.created_by
      AND earlier.criteria->'excel_batch'->>'id' = r.criteria->'excel_batch'->>'id'
      AND earlier.id < r.id
      AND earlier.status IN ('queued', 'running', 'partial', 'draft')
      AND (earlier.status IN ('queued', 'draft')
        OR NOT EXISTS (SELECT 1 FROM query_log q WHERE q.run_id = earlier.id)
        OR EXISTS (SELECT 1 FROM query_log q WHERE q.run_id = earlier.id
          AND q.status IN ('pending', 'scheduled', 'running', 'waiting_human')))
    WHERE r.id = ${runId}
    GROUP BY r.id
  `.execute(db);
  return result.rows[0]?.waiting ?? false;
}

/** Wake the next eligible rows immediately after discovery ends; old delayed jobs become no-ops. */
export async function advanceExcelBatch(db: Executor, runId: number): Promise<number> {
  const current = await db.selectFrom("run").select(["created_by", "criteria"]).where("id", "=", String(runId)).executeTakeFirst();
  const batch = (current?.criteria as { excel_batch?: { id?: string } } | null)?.excel_batch?.id;
  if (!batch || current?.created_by == null) return 0;
  const open = await db.selectFrom("query_log").select("id").where("run_id", "=", String(runId))
    .where("status", "in", ["pending", "scheduled", "running", "waiting_human"]).limit(1).executeTakeFirst();
  if (open) return 0;
  const queued = await db.selectFrom("run").select("id").where("created_by", "=", current.created_by)
    .where("status", "=", "queued").where(sql<boolean>`criteria->'excel_batch'->>'id' = ${batch}`).orderBy("id").limit(200).execute();
  let count = 0;
  for (const row of queued) {
    const id = Number(row.id);
    if (await excelBatchMustWait(db, id)) continue;
    await addJob(db, "keyword_wave", { runId: id }, { jobKey: `keyword:${id}`, queueName: `run:${id}`, priority: -10, maxAttempts: 5 });
    count++;
  }
  return count;
}
