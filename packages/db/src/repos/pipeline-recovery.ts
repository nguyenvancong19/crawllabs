import { sql } from "kysely";
import type { Db, Executor } from "../kysely.ts";
import { addJob } from "./jobs.ts";
import { excelBatchMustWait } from "./excel-batch.ts";
import { pipelineCounts } from "./snapshots.ts";

async function hasJob(db: Executor, task: string, key: string, queue?: string): Promise<boolean> {
  const result = await sql<{ found: boolean }>`SELECT EXISTS (
    SELECT 1 FROM graphile_worker.jobs WHERE task_identifier = ${task}
      AND (attempts < max_attempts OR locked_at IS NOT NULL)
      AND (key = ${key} OR (${queue ?? null}::text IS NOT NULL AND queue_name = ${queue ?? null}))
  ) AS found`.execute(db);
  return result.rows[0]!.found;
}

/** Repairs missing downstream jobs only. Never resubmits a paid SERP query or resets completed work. */
export async function recoverRunWork(db: Db, runId?: number): Promise<{ keyword: number; extract: number; recompute: number }> {
  return db.transaction().execute(async tx => {
    // Cron and an operator can request repair at the same time; one scan owns admission.
    await sql`SELECT pg_advisory_xact_lock(hashtext('sourcing:run-work-recovery'))`.execute(tx);
    let query = tx.selectFrom("run").select(["id", "status", "criteria"]).where("status", "in", ["queued", "running", "partial"]);
    if (runId !== undefined) query = query.where("id", "=", String(runId));
    const runs = await query.orderBy("id").limit(500).execute();
    const repaired = { keyword: 0, extract: 0, recompute: 0 };
    for (const run of runs) {
      const id = Number(run.id), queueName = `run:${id}`;
      if (run.status === "queued") {
        if (run.criteria && (run.criteria as Record<string, unknown>).excel_batch && await excelBatchMustWait(tx, id)) continue;
        if (!await hasJob(tx, "keyword_wave", `keyword:${id}`, queueName)) {
          await addJob(tx, "keyword_wave", { runId: id }, { queueName, jobKey: `keyword:${id}`, maxAttempts: 5, priority: -10 });
          repaired.keyword++;
        }
        continue;
      }
      const state = await pipelineCounts(tx, id);
      if (state.extractPending > 0 && !await hasJob(tx, "extract_flush", `extract:${id}`)) {
        const eligible = await tx.selectFrom("extract_pending").select("evidence_id").where("run_id", "=", run.id)
          .where(eb => eb.or([eb("leased_until", "is", null), eb("leased_until", "<", sql<Date>`now()`)]))
          .limit(1).executeTakeFirst();
        if (eligible) {
          await addJob(tx, "extract_flush", { runId: id }, { jobKey: `extract:${id}`, maxAttempts: 5 });
          repaired.extract++;
        }
      }
      if (state.queriesActive === 0 && state.queriesWaitingHuman === 0 && state.hitsPending === 0 && state.extractPending === 0 && state.openHumanTasks === 0
        && !await hasJob(tx, "recompute", `recompute:${id}`, queueName) && !await hasJob(tx, "finalize", `finalize:${id}`, queueName)) {
        await addJob(tx, "recompute", { runId: id }, { jobKey: `recompute:${id}`, queueName, maxAttempts: 5 });
        repaired.recompute++;
      }
    }
    return repaired;
  });
}
