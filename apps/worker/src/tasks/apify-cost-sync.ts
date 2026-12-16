import { sql } from "kysely";
import { addJob, recordApifyCost } from "@sourcinghub/db";
import { ApifyError } from "@sourcinghub/infra";
import type { JobHelpers } from "graphile-worker";
import type { WorkerDeps } from "../deps.ts";
import { TASKS } from "./names.ts";
export function apifyCostSync(deps: WorkerDeps) {
 return async (_raw: unknown, helpers: JobHelpers) => {
  if (!deps.apifyClient) return;
  const rows=(await sql<{actor_run_id:string}>`SELECT DISTINCT a.actor_run_id FROM apify_request a JOIN query_log q ON q.id=a.query_log_id JOIN run r ON r.id=q.run_id WHERE a.actor_run_id IS NOT NULL AND r.criteria->'apify_replay' IS NULL AND a.cost_status <> 'reused' AND ((a.cost_usd IS NULL AND a.cost_checks<12) OR (a.cost_usd IS NOT NULL AND a.cost_checks<3)) AND (a.cost_checked_at IS NULL OR a.cost_checked_at<now()-interval '5 minutes') LIMIT 10`.execute(deps.db)).rows;
  for (const row of rows) {
   try {
    const remote=await deps.apifyClient.getRun(row.actor_run_id);
    const terminal=["SUCCEEDED","FAILED","TIMED-OUT","ABORTED"].includes(remote.status);
    if (terminal && remote.usageTotalUsd != null) {
      await recordApifyCost(deps.db,row.actor_run_id,remote.usageTotalUsd,remote.startedAt?new Date(remote.startedAt):undefined);
    } else {
      await sql`UPDATE apify_request SET cost_checks=CASE WHEN ${terminal} THEN cost_checks+1 ELSE cost_checks END,cost_checked_at=now(),cost_status=CASE WHEN cost_usd IS NOT NULL THEN cost_status WHEN cost_checks>=11 THEN 'unavailable' ELSE 'pending' END WHERE actor_run_id=${row.actor_run_id} AND cost_status<>'reused'`.execute(deps.db);
    }
   } catch(error) {
    helpers.logger.warn(`apify-cost run=${row.actor_run_id} code=${error instanceof ApifyError?error.code:'SYNC_ERROR'}`);
    await sql`UPDATE apify_request SET cost_checks=cost_checks+1,cost_checked_at=now(),cost_status=CASE WHEN cost_usd IS NOT NULL THEN cost_status WHEN cost_checks>=11 THEN 'unavailable' ELSE 'pending' END WHERE actor_run_id=${row.actor_run_id} AND cost_status<>'reused'`.execute(deps.db);
   }
   const runs=(await sql<{run_id:string}>`SELECT DISTINCT q.run_id FROM apify_request a JOIN query_log q ON q.id=a.query_log_id WHERE a.actor_run_id=${row.actor_run_id}`.execute(deps.db)).rows;
   for(const run of runs) await addJob(deps.db,TASKS.runProgress,{runId:Number(run.run_id)},{jobKey:`progress:${run.run_id}`,jobKeyMode:"preserve_run_at"});
  }
 };
}
