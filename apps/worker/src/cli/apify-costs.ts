import { sql } from "kysely";
import { createDb,createPool,recordApifyCost } from "@sourcinghub/db";
import { ApifyClient,apifyConfiguration } from "@sourcinghub/infra";
import { loadWorkerSettings } from "../settings.ts";
const runId=Number(process.argv[2]);
if(!Number.isSafeInteger(runId)||runId<1)throw new Error("Usage: apify:costs <runId>");
const conf=apifyConfiguration(process.env);if(!conf)throw new Error("APIFY_TOKEN chưa được nạp.");
const settings=loadWorkerSettings();const db=createDb(createPool({databaseUrl:settings.DATABASE_URL,schema:settings.DB_SCHEMA,max:2,onError:()=>undefined}));
try{
 const rows=(await sql<{actor_run_id:string}>`SELECT DISTINCT a.actor_run_id FROM apify_request a JOIN query_log q ON q.id=a.query_log_id WHERE q.run_id=${runId} AND a.actor_run_id IS NOT NULL`.execute(db)).rows;
 if(!rows.length)throw new Error("Không có actor run đã lưu; không tạo actor mới.");
 const client=new ApifyClient(conf);
 for(const row of rows){
  const remote=await client.getRun(row.actor_run_id);
  if(["SUCCEEDED","FAILED","ABORTED","TIMED-OUT"].includes(remote.status)&&remote.usageTotalUsd!=null){
   await recordApifyCost(db,row.actor_run_id,remote.usageTotalUsd,remote.startedAt?new Date(remote.startedAt):undefined);
   process.stdout.write(`${row.actor_run_id}: $${remote.usageTotalUsd.toFixed(6)}; đã đồng bộ một lần ở run gốc.\n`);
  }else process.stdout.write(`${row.actor_run_id}: chưa có tổng phí cuối cùng (${remote.status}); không ghi $0.\n`);
 }
}finally{await db.destroy();}
