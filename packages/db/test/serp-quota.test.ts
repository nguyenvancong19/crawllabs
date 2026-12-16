import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRun, insertQueries, reserveSerpSlots, rawSerpAllowance, patchCheckpoint, getSerpProgress, upsertSerpHit, lockSerpRun } from "../src/index.ts";
import { createTestDatabase, pgAvailable, type TestDatabase } from "./support.ts";
let t: TestDatabase;
beforeAll(async () => { if (pgAvailable) t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
describe.skipIf(!pgAvailable)("shared raw SERP quota", () => {
  it("reserves the full selected request depth instead of a fair-share slice for new runs", async () => {
    const limits = { max_raw_urls: 1400, depth_per_query: 700, allocation: "per_query" as const };
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu", "bing_cn"], criteria: { serp_limits: limits } });
    const queries = await insertQueries(t.db, runId, Array.from({ length: 60 }, (_, i) => ({ source: i % 2 ? "bing_cn" : "baidu", text: `deep${i}`, textSha256: i.toString(16).padStart(64, "0"), origin: "extra" })));
    expect(await reserveSerpSlots(t.db, runId, queries[0]!.id, limits, 700)).toMatchObject({ status: "ready", slots: 700 });
    expect(await reserveSerpSlots(t.db, runId, queries[1]!.id, limits, 500)).toMatchObject({ status: "ready", slots: 500 });
    expect(await reserveSerpSlots(t.db, runId, queries[2]!.id, limits, 700)).toMatchObject({ status: "ready", slots: 200 });
    expect(await reserveSerpSlots(t.db, runId, queries[3]!.id, limits, 700)).toMatchObject({ status: "wait", slots: 0 });
  });
  it("serializes concurrent workers and returns unused slots without double counting retries", async () => {
    const limits = { max_raw_urls: 20, depth_per_query: 700 };
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu", "bing_cn"], criteria: { serp_limits: limits } });
    const queries = await insertQueries(t.db, runId, ["baidu", "bing_cn", "baidu"].map((source,i) => ({ source, text: `q${i}`, textSha256: `${i}`.repeat(64), origin: "extra" })));
    const allocations = await Promise.all(queries.map(q => reserveSerpSlots(t.db, runId, q.id, limits, 700)));
    expect(allocations.reduce((n,a) => n + a.slots, 0)).toBe(20);
    expect(allocations.filter(a => a.status === "wait")).toHaveLength(1);
    for (const [i,a] of allocations.entries()) if (a.status === "ready") {
      await t.db.transaction().execute(async tx => {
        const allowance = await rawSerpAllowance(tx, runId, queries[i]!.id, limits);
        expect(allowance.count).toBe(10);
        await patchCheckpoint(tx, queries[i]!.id, { raw_serp_done: true, raw_serp_slots: 0, raw_serp_count: 7, raw_serp_kept: 3, raw_serp_duplicates: 2, raw_serp_excluded: 2 });
      });
      expect((await reserveSerpSlots(t.db, runId, queries[i]!.id, limits, 700)).status).toBe("done");
    }
    const waiting = queries[allocations.findIndex(a => a.status === "wait")]!;
    expect(await reserveSerpSlots(t.db, runId, waiting.id, limits, 700)).toMatchObject({ status: "ready", slots: 6 });
    expect(await getSerpProgress(t.db, runId)).toMatchObject({ raw_urls: 14, max_raw_urls: 20, kept_urls: 6, duplicate_urls: 4, excluded_urls: 4 });
  });
  it("shares a URL between Bing and Baidu while retaining both query links", async () => {
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu", "bing_cn"] });
    const queries = await insertQueries(t.db, runId, ["baidu", "bing_cn"].map((source,i) => ({ source, text: "q", textSha256: `${i+3}`.repeat(64), origin: "extra" })));
    const hits = await Promise.all(queries.map((q,i) => t.db.transaction().execute(async tx => {
      await lockSerpRun(tx, runId);
      return upsertSerpHit(tx, runId, { source: i ? "bing_cn" : "baidu", url: "https://supplier.cn/", urlSha256: "a".repeat(64) }, q.id);
    })));
    expect(hits[0]!.id).toBe(hits[1]!.id);
    expect(hits.filter(h => h?.created)).toHaveLength(1);
    const links = await t.db.selectFrom("raw_hit_query").selectAll().where("raw_hit_id", "=", String(hits[0]!.id)).execute();
    expect(links).toHaveLength(2);
  });

  it("refunds duplicate/excluded slots and fills the unique target across both sources", async () => {
    const limits = { max_raw_urls: 20, depth_per_query: 100, allocation: "per_query" as const, quota_basis: "unique" as const };
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu", "bing_cn"], criteria: { serp_limits: limits } });
    const queries = await insertQueries(t.db, runId, ["baidu", "bing_cn", "baidu"].map((source, i) => ({ source, text: `unique${i}`, textSha256: `${i+7}`.repeat(64), origin: "extra" })));
    expect(await reserveSerpSlots(t.db, runId, queries[0]!.id, limits, 100)).toMatchObject({ status: "ready", slots: 20 });
    expect(await reserveSerpSlots(t.db, runId, queries[1]!.id, limits, 100)).toMatchObject({ status: "wait" });
    await patchCheckpoint(t.db, queries[0]!.id, { raw_serp_done: true, raw_serp_slots: 0, raw_serp_count: 100, raw_serp_kept: 1, raw_serp_duplicates: 89, raw_serp_excluded: 10 });
    expect(await reserveSerpSlots(t.db, runId, queries[1]!.id, limits, 100)).toMatchObject({ status: "ready", slots: 19 });
    await patchCheckpoint(t.db, queries[1]!.id, { raw_serp_done: true, raw_serp_slots: 0, raw_serp_count: 100, raw_serp_kept: 0, raw_serp_duplicates: 100 });
    expect(await reserveSerpSlots(t.db, runId, queries[2]!.id, limits, 100)).toMatchObject({ status: "ready", slots: 19 });
    await patchCheckpoint(t.db, queries[2]!.id, { raw_serp_done: true, raw_serp_slots: 0, raw_serp_count: 100, raw_serp_kept: 19, raw_serp_duplicates: 81 });
    expect(await getSerpProgress(t.db, runId)).toMatchObject({ quota_basis: "unique", kept_urls: 20, raw_urls: 300, duplicate_urls: 270, excluded_urls: 10 });
    await t.db.transaction().execute(async tx => {
      await lockSerpRun(tx, runId);
      expect(await upsertSerpHit(tx, runId, { source: "baidu", url: "https://over-cap.cn/", urlSha256: "f".repeat(64) }, queries[0]!.id, false)).toBeNull();
    });
  });

  it("still collects a task DataForSEO already billed when other queries filled the quota", async () => {
    const limits = { max_raw_urls: 20, depth_per_query: 100, allocation: "per_query" as const };
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu"], criteria: { serp_limits: limits } });
    const [filler, posted] = await insertQueries(t.db, runId, [0, 1].map((i) => ({ source: "baidu", text: `paid${i}`, textSha256: `e${i}`.padStart(64, "0"), origin: "extra" as const })));
    await patchCheckpoint(t.db, filler!.id, { raw_serp_done: true, raw_serp_count: 20 });
    await patchCheckpoint(t.db, posted!.id, { phase: "waiting", task_id: "task-billed" });

    expect(await reserveSerpSlots(t.db, runId, posted!.id, limits, 100)).toMatchObject({ status: "ready" });
  });
});
