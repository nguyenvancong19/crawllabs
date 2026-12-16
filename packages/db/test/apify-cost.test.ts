import { afterAll,beforeAll,describe,expect,it } from "vitest";
import { sql } from "kysely";
import { createTestDatabase,pgAvailable,type TestDatabase,insertRun } from "./support.ts";
import { insertQueries,recordApifyCost,runSpendUsd,getRunView } from "../src/index.ts";
describe.skipIf(!pgAvailable)("Apify external invoices (PostgreSQL)",()=>{
 let t:TestDatabase;
 beforeAll(async()=>{t=await createTestDatabase();});afterAll(async()=>{await t?.drop();});
 async function bind(id:string){const run=await insertRun(t.db); const [q]=await insertQueries(t.db,run,[{source:"apify_alibaba",text:id,textSha256:id.padEnd(64,"a"),origin:"manual"}]); await sql`INSERT INTO apify_request(query_log_id,status,actor_run_id) VALUES(${q!.id},'applied',${id})`.execute(t.db);return {run,q:q!.id};}
 it("upserts one charge across concurrent retries and updates late totals",async()=>{
  const {run}=await bind("InvoiceA");
  await Promise.all([recordApifyCost(t.db,"InvoiceA",0.505),recordApifyCost(t.db,"InvoiceA",0.505)]);
  let rows=await t.db.selectFrom("api_usage").selectAll().where("external_ref","=","apify:InvoiceA").execute();
  expect(rows).toHaveLength(1);expect(Number(rows[0]!.cost_usd)).toBe(.505);
  await recordApifyCost(t.db,"InvoiceA",.51);
  rows=await t.db.selectFrom("api_usage").selectAll().where("external_ref","=","apify:InvoiceA").execute();
  expect(rows).toHaveLength(1);expect(Number(rows[0]!.cost_usd)).toBe(.51);
  expect(await runSpendUsd(t.db,run,"serp")).toBe(0);expect(await runSpendUsd(t.db,run,"llm")).toBe(0);
  expect((await getRunView(t.db,run))!.progress.costUsd).toBe(.51);
 });
 it("keeps invoice ownership on the original run after replay",async()=>{
  const original=await bind("InvoiceB");const replay=await insertRun(t.db);
  await t.db.updateTable("run").set({criteria:JSON.stringify({apify_replay:{source_query_id:String(original.q)}})}).where("id","=",String(replay)).execute();
  const [q]=await insertQueries(t.db,replay,[{source:"apify_alibaba",text:"replay",textSha256:"b".repeat(64),origin:"manual"}]);
  await sql`INSERT INTO apify_request(query_log_id,status,actor_run_id) VALUES(${q!.id},'reading','InvoiceB')`.execute(t.db);
  await recordApifyCost(t.db,"InvoiceB",.505);
  const rows=await t.db.selectFrom("api_usage").selectAll().where("external_ref","=","apify:InvoiceB").execute();
  expect(rows).toHaveLength(1);expect(Number(rows[0]!.run_id)).toBe(original.run);
  expect((await getRunView(t.db,replay))!.progress.costUsd).toBe(0);
 });
 it("records a published zero, rejects malformed or negative charges",async()=>{
  await bind("InvoiceC");await recordApifyCost(t.db,"InvoiceC",0);
  expect(Number((await t.db.selectFrom("api_usage").selectAll().where("external_ref","=","apify:InvoiceC").executeTakeFirstOrThrow()).cost_usd)).toBe(0);
  await expect(recordApifyCost(t.db,"InvoiceC",NaN)).rejects.toThrow("Invalid");
  await expect(recordApifyCost(t.db,"InvoiceC",-1)).rejects.toThrow("Invalid");
 });
});
