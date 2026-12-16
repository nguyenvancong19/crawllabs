import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  activeConfigIds,
  createRun,
  cancelRun,
  deferQuery,
  finishQueryAttempt,
  getQueryLog,
  getRun,
  getRunView,
  insertClaims,
  insertQueries,
  markQueryRunning,
  patchCheckpoint,
  hasRunEvent,
  skipUnsentQueries,
  recordEvidence,
  refreshRunProgress,
  saveConfigVersion,
  seedConfigVersions,
  similarDirectoryPage,
  startRun,
  upsertHit,
} from "../src/index.ts";
import { createTestDatabase, pgAvailable, type TestDatabase } from "./support.ts";

let t: TestDatabase;
beforeAll(async () => {
  if (pgAvailable) t = await createTestDatabase();
});
afterAll(async () => {
  await t?.drop();
});

describe.skipIf(!pgAvailable)("config versions", () => {
  it("seeds once, de-duplicates equal bodies and pins active versions on new runs", async () => {
    expect(await seedConfigVersions(t.db, { keywords: { schema_ver: "1", b: 1, a: 2 }, budget: { x: 1 } })).toEqual(["keywords", "budget"]);
    expect(await seedConfigVersions(t.db, { keywords: { schema_ver: "1", a: 2, b: 1 } })).toEqual([]);
    // An untouched seed follows a changed default file…
    expect(await seedConfigVersions(t.db, { budget: { x: 1, y: 2 } })).toEqual(["budget"]);
    // …but a version saved by someone is never replaced by the defaults.
    await saveConfigVersion(t.db, "budget", { x: 1, edited: true }, { activate: true });
    expect(await seedConfigVersions(t.db, { budget: { x: 1, y: 3 } })).toEqual([]);

    const same = await saveConfigVersion(t.db, "keywords", { a: 2, schema_ver: "1", b: 1 });
    const active = await activeConfigIds(t.db);
    expect(same.id).toBe(active.keywords);

    const next = await saveConfigVersion(t.db, "budget", { x: 2 }, { activate: true });
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu"], configOverrides: { keywords: 999 } });
    expect((await getRun(t.db, runId))?.configVersions).toEqual({ keywords: 999, budget: next.id });
  });
});

describe.skipIf(!pgAvailable)("discovery log", () => {
  it("does not count capacity waits as attempts, retains results and cannot overwrite cancellation", async () => {
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["alibaba1688"] });
    const [query] = await insertQueries(t.db, runId, [{ source: "alibaba1688", text: "wait", textSha256: "e".repeat(64), origin: "extra" }]);
    const id = query!.id;
    await finishQueryAttempt(t.db, id, { status: "scheduled", attempt: "rescheduled", resultCount: 2, startedAt: new Date() });
    for (let i = 0; i < 3; i++) await deferQuery(t.db, id, { reasonDetail: "Chờ profile", delayS: 30 });
    const waiting = await t.db.selectFrom("query_log").selectAll().where("id", "=", String(id)).executeTakeFirstOrThrow();
    expect(waiting).toMatchObject({ status: "scheduled", attempts: 1, result_count: 2, checkpoint: { wait_count: 3 } });
    expect(waiting.next_attempt_at).toBeInstanceOf(Date);
    await markQueryRunning(t.db, id, "host-1");
    const running = await t.db.selectFrom("query_log").selectAll().where("id", "=", String(id)).executeTakeFirstOrThrow();
    expect(running).toMatchObject({ status: "running", reason_code: null, reason_detail: null, result_count: 2, next_attempt_at: null });
    const latest = await t.db.selectFrom("run_event").select("payload").where("run_id", "=", String(runId)).where("type", "=", "query.updated").orderBy("id", "desc").executeTakeFirstOrThrow();
    expect(latest.payload).toMatchObject({ status: "running", reason_detail: null, attempts: 1, result_count: 2 });
    await cancelRun(t.db, runId);
    await finishQueryAttempt(t.db, id, { status: "ok", attempt: "ok", resultCount: 9, startedAt: new Date() });
    await deferQuery(t.db, id, { reasonDetail: "Old wait", delayS: 30 });
    const cancelled = await t.db.selectFrom("query_log").selectAll().where("id", "=", String(id)).executeTakeFirstOrThrow();
    expect(cancelled).toMatchObject({ status: "skipped", reason_code: "CANCELLED", reason_detail: "Lần chạy đã được hủy.", attempts: 1, result_count: 2 });
  });
  it("skips only the search queries never sent once the budget is spent", async () => {
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu", "bing_cn", "alibaba1688"] });
    const [unsent, paid, other, done] = await insertQueries(t.db, runId, ["baidu", "bing_cn", "alibaba1688", "baidu"].map((source, index) => ({ source, text: `q${index}`, textSha256: String(index + 5).repeat(64), origin: "extra" })));
    await patchCheckpoint(t.db, paid!.id, { task_id: "paid-task" });
    await finishQueryAttempt(t.db, done!.id, { status: "ok", attempt: "ok", startedAt: new Date() });

    expect(await skipUnsentQueries(t.db, runId, ["baidu", "bing_cn", "baidu_b2b"], "BUDGET_EXCEEDED", "Hết ngân sách")).toBe(1);
    expect(await hasRunEvent(t.db, runId, "budget.exceeded")).toBe(false);
    const statuses = await t.db.selectFrom("query_log").select(["id", "status", "reason_code"]).where("run_id", "=", String(runId)).orderBy("id").execute();
    expect(statuses.map((r) => [Number(r.id), r.status, r.reason_code])).toEqual([
      [unsent!.id, "skipped", "BUDGET_EXCEEDED"], [paid!.id, "pending", null], [other!.id, "pending", null], [done!.id, "ok", null],
    ]);
  });

  it("reports whole-run query counts and partial 1688 work through the HTTP/SSE read model", async () => {
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu", "bing_cn", "alibaba1688"] });
    const queries = await insertQueries(t.db, runId, ["baidu", "bing_cn", "alibaba1688"].map((source, index) => ({ source, text: "keyword", textSha256: String(index + 1).repeat(64), origin: "extra" })));
    await finishQueryAttempt(t.db, queries[0]!.id, { status: "ok", attempt: "ok", startedAt: new Date() });
    await finishQueryAttempt(t.db, queries[1]!.id, { status: "skipped", attempt: "skipped", startedAt: new Date() });
    await t.db.updateTable("query_log").set({ status: "scheduled", last_ran_at: new Date() }).where("id", "=", String(queries[2]!.id)).execute();
    await patchCheckpoint(t.db, queries[2]!.id, { searched: true, urls: ["a", "b", "c"], index: 1, collected_shops: ["https://factory.1688.com/"] });
    const view = await getRunView(t.db, runId);
    expect(view?.progress.queries).toMatchObject({ total: 3, ok: 1, skipped: 1, running: 1, pending: 0, partial: 0.5 });
    expect(view?.progress.alibaba1688?.shops).toBe(1);
    expect((await refreshRunProgress(t.db, runId)).queries).toMatchObject({ total: 3, ok: 1, skipped: 1, running: 1, pending: 0 });
    await t.db.updateTable("query_log").set({ status: "waiting_human" }).where("id", "=", String(queries[2]!.id)).execute();
    expect((await getRunView(t.db, runId))?.progress.queries).toMatchObject({ running: 0, waiting: 1, partial: 0.5 });
  });

  it("freezes queries, records attempts and keeps checkpoints", async () => {
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu"] });
    expect(await startRun(t.db, runId, "f".repeat(64))).toBe(true);
    expect(await startRun(t.db, runId, "f".repeat(64))).toBe(false);

    const q = { source: "baidu", text: "雅诗兰黛 批发", textSha256: "a".repeat(64), origin: "template" as const };
    const created = await insertQueries(t.db, runId, [q, { ...q, source: "bing_cn" }]);
    expect(await insertQueries(t.db, runId, [q])).toEqual([]);

    const id = created[0]!.id;
    await patchCheckpoint(t.db, id, { phase: "submitting" });
    await patchCheckpoint(t.db, id, { task_id: "t1" });
    await finishQueryAttempt(t.db, id, { status: "scheduled", attempt: "rescheduled", reasonCode: "RATE_LIMITED", startedAt: new Date() });
    await finishQueryAttempt(t.db, id, { status: "ok", attempt: "ok", resultCount: 7, startedAt: new Date() });

    expect(await getQueryLog(t.db, id)).toMatchObject({ status: "ok", attempts: 2, checkpoint: { phase: "submitting", task_id: "t1" } });
    const attempts = await t.db.selectFrom("query_attempt").select(["attempt_no", "status"]).where("query_log_id", "=", String(id)).orderBy("attempt_no").execute();
    expect(attempts).toEqual([
      { attempt_no: 1, status: "rescheduled" },
      { attempt_no: 2, status: "ok" },
    ]);
  });

  it("upserts hits with the best rank and links every query, then counts progress", async () => {
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu"] });
    const [q1, q2] = await insertQueries(t.db, runId, [
      { source: "baidu", text: "a", textSha256: "1".repeat(64), origin: "template" },
      { source: "baidu", text: "b", textSha256: "2".repeat(64), origin: "template" },
    ]);
    const hit = { source: "baidu", url: "https://a.cn/", urlSha256: "3".repeat(64), title: "A" };

    const first = await upsertHit(t.db, runId, { ...hit, rank: 5 }, q1!.id);
    const again = await upsertHit(t.db, runId, { ...hit, rank: 2, title: "B" }, q2!.id);

    expect([first.created, again.created, again.id]).toEqual([true, false, first.id]);
    const row = await t.db.selectFrom("raw_hit").select(["best_rank", "title"]).where("id", "=", String(first.id)).executeTakeFirstOrThrow();
    expect(row).toEqual({ best_rank: 2, title: "A" });
    const links = await t.db.selectFrom("raw_hit_query").select("query_log_id").where("raw_hit_id", "=", String(first.id)).execute();
    expect(links).toHaveLength(2);

    const { evidenceId } = await recordEvidence(
      t.db,
      { runId, rawHitId: first.id, parentId: null, sourceType: "website", url: hit.url, finalUrl: hit.url, domain: "a.cn", httpStatus: 200, renderMode: "http", egress: "sg", fetchedAt: new Date() },
      null,
    );
    const claim = { field: "phone", rawValue: "020-1", normValue: "+86201", attrs: {}, quote: "电话 020-1", sourceType: "website", sourceGroup: "site:a.cn", extractedBy: "rules" as const };
    expect(await insertClaims(t.db, evidenceId, new Date(), [claim, claim])).toBe(1);

    expect(await refreshRunProgress(t.db, runId)).toMatchObject({ queries: { total: 2, pending: 2 }, hits: 1, evidence: 1, claims: 1 });
  });

  it("groups near-duplicate directory pages by simhash distance", async () => {
    const runId = await createRun(t.db, { brandKeys: ["b"], cityKey: "c", supplierTypes: ["t"], sources: ["baidu"] });
    const evidence = (sha: string, simhash: bigint) =>
      recordEvidence(
        t.db,
        { runId, rawHitId: null, parentId: null, sourceType: "directory", url: null, finalUrl: null, domain: "dir.cn", httpStatus: 200, renderMode: "http", egress: null, fetchedAt: new Date() },
        { sha256: sha, contentType: "text/html", charset: null, byteSize: 1, textChars: 1, keyRaw: `evidence/${sha.slice(0, 2)}/${sha}/page.html.gz`, keyText: null, simhash },
      );
    await evidence("d".repeat(64), -0b1010n);

    expect(await similarDirectoryPage(t.db, runId, -0b1011n)).toBe(-0b1010n);
    expect(await similarDirectoryPage(t.db, runId, 0x7fffn)).toBeNull();
  });
});
