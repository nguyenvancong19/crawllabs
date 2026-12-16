/** Read-only stage report; no provider calls, no actor creation, no secrets in output. */
import { sql } from "kysely";
import { createDb,createPool } from "@sourcinghub/db";
import { loadWorkerSettings } from "../settings.ts";
const runId=Number(process.argv[2]);
if(!Number.isSafeInteger(runId)||runId<1)throw new Error("Usage: apify:doctor <runId>");
const settings=loadWorkerSettings();
const db=createDb(createPool({databaseUrl:settings.DATABASE_URL,schema:settings.DB_SCHEMA,max:1,onError:()=>undefined}));
try{
 const run=await db.selectFrom("run").select(["id","status","sources","failure_reason"]).where("id","=",String(runId)).executeTakeFirst();
 if(!run)throw new Error("Run không tồn tại.");
 const queries=await db.selectFrom("query_log").select(["id","source","query_text","status","reason_detail","checkpoint"]).where("run_id","=",String(runId)).where("source","like","apify_%").execute();
 const receipts=await sql`SELECT a.query_log_id,a.status,a.actor_run_id,a.dataset_id,a.next_offset,a.result_count FROM apify_request a JOIN query_log q ON q.id=a.query_log_id WHERE q.run_id=${runId}`.execute(db);
 const claims=await sql`SELECT c.field,count(*)::int AS count FROM claim c JOIN evidence e ON e.id=c.evidence_id WHERE e.run_id=${runId} GROUP BY c.field ORDER BY c.field`.execute(db);
 const snapshots=await db.selectFrom("run_snapshot").select(["seq","counts","created_at","is_final"]).where("run_id","=",String(runId)).orderBy("seq","desc").limit(3).execute();
 const jobs=await sql`SELECT task_identifier,attempts,max_attempts FROM graphile_worker.jobs WHERE (task_identifier='discover_apify' AND payload->>'queryLogId' IN (SELECT id::text FROM query_log WHERE run_id=${runId})) OR (task_identifier IN ('recompute','finalize') AND payload->>'runId'=${String(runId)})`.execute(db);
 const result={run,token_loaded:Boolean(process.env.APIFY_TOKEN?.trim()),queries:queries.map(q=>{const cp=(q.checkpoint??{}) as Record<string,unknown>;const d=cp.apify_diagnostics as Record<string,unknown>|undefined;return {id:q.id,source:q.source,query:q.query_text,status:q.status,reason:q.reason_detail,diagnostics:d?{version:d.version,received:d.received,kept:d.kept,excluded:d.excluded,invalid:d.invalid}:null,filter:cp.apify_filter??null};}),receipts:receipts.rows,claims:claims.rows,snapshots,jobs:jobs.rows};
 process.stdout.write(JSON.stringify(result,null,2)+"\n");
}finally{await db.destroy();}
