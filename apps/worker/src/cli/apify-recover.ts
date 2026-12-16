import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { sql } from "kysely";
import { alibabaResellerDecision, apifyOptions, includes1688Term, querySha256, searchNames, selectApifyCandidate } from "@sourcinghub/core";
import { addJob, createDb, createPool, createRun, getRun, recordApifyCost, insertQueries, startRun } from "@sourcinghub/db";
import { ApifyClient, ApifyAlibabaSource, apifyConfiguration } from "@sourcinghub/infra";
import { readExistingDataset } from "../apify/recover-dataset.ts";
import { RunConfigCache } from "../run-config.ts";
import { loadWorkerSettings } from "../settings.ts";
const emit=(message:string)=>process.stdout.write(`${message}\n`);
const {values}=parseArgs({options:{run:{type:"string"},query:{type:"string"},apply:{type:"boolean",default:false},out:{type:"string"}}});
const runId=Number(values.run);
if(!Number.isSafeInteger(runId)||runId<1) throw new Error("Usage: apify:recover --run 134 [--query ID] [--apply] [--out report.json]");
const conf=apifyConfiguration(process.env);
if(!conf) throw new Error("APIFY_TOKEN chưa được nạp. Không tạo actor mới.");
const settings=loadWorkerSettings();
const db=createDb(createPool({databaseUrl:settings.DATABASE_URL,schema:settings.DB_SCHEMA,max:2,onError:()=>undefined}));
try {
  const source=await getRun(db,runId);
  if(!source) throw new Error("Run không tồn tại.");
  let query=db.selectFrom("query_log").select(["id","query_text"]).where("run_id","=",String(runId)).where("source","=","apify_alibaba");
  if(values.query) {if(!/^\d+$/.test(values.query))throw new Error("Query ID không hợp lệ."); query=query.where("id","=",values.query);}
  const queries=await query.execute();
  if(queries.length!==1) throw new Error("Cần đúng một truy vấn Alibaba; thêm --query ID nếu run có nhiều truy vấn.");
  const q=queries[0]!;
  const receipt=(await sql<{actor_run_id:string|null}>`SELECT actor_run_id FROM apify_request WHERE query_log_id=${q.id}`.execute(db)).rows[0];
  if(!receipt?.actor_run_id) throw new Error("Không có ID actor run đã lưu. Dừng, tuyệt đối không tự tạo actor thay thế.");
  const dataset=await readExistingDataset(new ApifyClient(conf),receipt.actor_run_id);
  const out=resolve(process.env.INIT_CWD??process.cwd(),values.out??`apify-recovery-${runId}-${Date.now()}.json`);
  await writeFile(`${out}.dataset.json`,JSON.stringify({actorRunId:receipt.actor_run_id,datasetId:dataset.datasetId,received:dataset.rows.length,usageTotalUsd:dataset.usageTotalUsd,items:dataset.rows},null,2),{encoding:"utf8",flag:"wx"});
  emit(`Dataset gốc đã lưu đủ ${dataset.rows.length} dòng: ${out}.dataset.json`);
  if(dataset.rows.length>500)throw new Error("Dataset trên 500 dòng vượt giới hạn xử lý hiện tại. Dừng, không cắt mất dữ liệu.");
  const config=await new RunConfigCache(db).get(source);
  const adapter=new ApifyAlibabaSource();
  const report=dataset.rows.map((row,index)=>{
    try {
      const c=adapter.map(row), policy=alibabaResellerDecision(c);
      const brands=source.brandKeys.filter(key=>(config.keywords.brands[key]?searchNames(config.keywords.brands[key]!):[key]).some(alias=>includes1688Term(c.productTitle??"",alias)));
      return {row:index+1,candidate:selectApifyCandidate(c),brands,decision:!policy.keep?policy:!brands.length?{keep:false,code:"NO_BRAND",reason:"Chưa thấy brand mục tiêu trong tiêu đề sản phẩm."}:policy};
    }catch{return {row:index+1,decision:{keep:false,code:"MAPPING_ERROR",reason:"Không khớp schema/URL; cần kiểm tra dòng dataset gốc."}};}
  });
  await writeFile(out,JSON.stringify({sourceRunId:runId,sourceQueryId:Number(q.id),actorRunId:receipt.actor_run_id,datasetId:dataset.datasetId,apifyCostUsd:dataset.usageTotalUsd,datasetRows:dataset.rows,received:report.length,kept:report.filter(r=>r.decision.keep).length,rows:report},null,2),{encoding:"utf8",flag:"wx"});
  emit(`Đã đọc ${report.length} dòng dataset đã có. Báo cáo tất cả dòng: ${out}. Không tạo actor mới.`);
  if(dataset.usageTotalUsd!=null) {
    try { await recordApifyCost(db,receipt.actor_run_id,dataset.usageTotalUsd,dataset.startedAt?new Date(dataset.startedAt):undefined); emit(`Phí actor: $${dataset.usageTotalUsd.toFixed(6)}, ghi tại run gốc #${runId}.`); }
    catch { emit("Đã lưu dữ liệu; chưa đồng bộ được phí. Kiểm tra migration 0015 rồi chạy apify:costs."); }
  }
  emit(`Giữ theo bộ lọc: ${report.filter(r=>r.decision.keep).length}/${report.length}; lý do: ${JSON.stringify(report.reduce<Record<string,number>>((acc,r)=>{acc[r.decision.code]=(acc[r.decision.code]??0)+1;return acc;},{}))}`);
  if(values.apply){
    const recovered=await db.transaction().execute(async tx=>{
      await sql`SELECT pg_advisory_xact_lock(hashtext(${'apify-recover:'+q.id}))`.execute(tx);
      const old=await sql<{id:string}>`SELECT id FROM run WHERE criteria->'apify_replay'->>'source_query_id'=${String(q.id)} AND criteria->'apify_replay'->>'import_version'='5' LIMIT 1`.execute(tx);
      if(old.rows[0])return Number(old.rows[0].id);
      const owner=await tx.selectFrom("run").select("created_by").where("id","=",String(runId)).executeTakeFirstOrThrow();
      const id=await createRun(tx,{brandKeys:source.brandKeys,cityKey:source.cityKey,supplierTypes:source.supplierTypes,extraKeywords:source.extraKeywords,sources:["apify_alibaba"],mode:source.mode,createdBy:owner.created_by===null?null:Number(owner.created_by),configOverrides:source.configVersions,criteria:{...source.criteria,apify:{...apifyOptions(source.criteria??{}),max_results:Math.max(1,dataset.rows.length),browser_enrich:false},apify_replay:{import_version:5,source_query_id:String(q.id),actor_run_id:receipt.actor_run_id,dataset_id:dataset.datasetId}}});
      await tx.updateTable("run").set({reference_list_id:source.referenceListId===null?null:String(source.referenceListId)}).where("id","=",String(id)).execute();
      await startRun(tx,id,querySha256(q.query_text));
      const inserted=await insertQueries(tx,id,[{source:"apify_alibaba",text:q.query_text,textSha256:querySha256(q.query_text),origin:"manual"}]);
      const child=inserted[0]!;
      await sql`INSERT INTO apify_request(query_log_id,status,actor_run_id,dataset_id,cost_status,cost_usd) VALUES(${child.id},'reading',${receipt.actor_run_id},${dataset.datasetId},'reused',${dataset.usageTotalUsd})`.execute(tx);
      await addJob(tx,"discover_apify",{queryLogId:child.id},{jobKey:`apify-replay:${child.id}`,queueName:"apify",maxAttempts:5});
      return id;
    });
    emit(`Run khôi phục: #${recovered}. Mở /runs/${recovered}; worker đọc dataset đã có. Không sửa run gốc #${runId}.`);
  } else emit("Thêm --apply để đưa dataset vào một run khôi phục trong dự án.");
} finally {await db.destroy();}
