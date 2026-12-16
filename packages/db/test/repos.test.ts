import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  blobUploadStatus,
  checkCircuit,
  commitBudget,
  completeExtract,
  configureBucket,
  countExtractPending,
  enqueueExtract,
  findCachedCall,
  leaseExtract,
  loadSealedSecret,
  markBlobUploaded,
  rateTake,
  rateTakeAll,
  recordEvidence,
  recordOutcome,
  releaseBudget,
  releaseStaleReservations,
  reserveBudget,
  saveCall,
  stalePendingUploads,
  storeSealedSecret,
  type BudgetLimits,
  type EvidenceRecord,
  type LlmCallRecord,
} from "../src/index.ts";
import { createTestDatabase, insertRun, pgAvailable, type TestDatabase } from "./support.ts";

let t: TestDatabase;

beforeAll(async () => {
  if (pgAvailable) t = await createTestDatabase();
});

afterAll(async () => {
  await t?.drop();
});

const parallel = <T>(n: number, fn: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));

describe.skipIf(!pgAvailable)("rate limiter", () => {
  it("hands out exactly the capacity to 8 parallel takers", async () => {
    const bucket = { key: "src:test-parallel", cost: 1, capacity: 3, refillPerSec: 0.001 };

    const waits = await parallel(8, () => rateTake(t.db, bucket));

    expect(waits.filter((w) => w === 0)).toHaveLength(3);
    expect(Math.min(...waits.filter((w) => w > 0))).toBeGreaterThan(900);
  });

  it("stops at the first short bucket and reconfigures without refilling", async () => {
    const free = { key: "llm:test:rpm", cost: 1, capacity: 10, refillPerSec: 1 };
    const short = { key: "llm:test:tpm", cost: 50, capacity: 10, refillPerSec: 5 };

    expect(await rateTakeAll(t.db, [free, short])).toBeCloseTo(8, 0);

    await configureBucket(t.db, "llm:test:tpm", 100, 5);
    const row = await t.db.selectFrom("rate_bucket").selectAll().where("key", "=", "llm:test:tpm").executeTakeFirstOrThrow();
    expect(Number(row.capacity)).toBe(100);
    expect(Number(row.tokens)).toBeLessThanOrEqual(10.5);
  });
});

describe.skipIf(!pgAvailable)("circuit breaker", () => {
  const policy = { failureThreshold: 2, cooldownS: 60, maxCooldownS: 100 };

  it("opens, probes, backs off and recovers, emitting events", async () => {
    const key = "dom:flaky.cn";
    const t0 = new Date("2026-10-11T00:00:00Z");
    const at = (s: number) => new Date(t0.getTime() + s * 1_000);

    await recordOutcome(t.db, key, { ok: false, reason: "HTTP_5XX" }, policy, at(0));
    const opened = await recordOutcome(t.db, key, { ok: false, reason: "TIMEOUT" }, policy, at(1));
    expect(opened).toMatchObject({ changed: true, record: { state: "open", cooldownS: 60 } });
    expect(await checkCircuit(t.db, key, policy, at(30))).toEqual({ allowed: false, openUntil: at(61) });
    // Cooldown over: of 6 parallel callers exactly one gets the half-open probe.
    const gates = await parallel(6, () => checkCircuit(t.db, key, policy, at(61)));
    expect(gates.filter((g) => g.allowed)).toEqual([{ allowed: true, state: "half_open" }]);
    expect(await checkCircuit(t.db, key, policy, at(70))).toMatchObject({ allowed: false });

    const reopened = await recordOutcome(t.db, key, { ok: false, reason: "TIMEOUT" }, policy, at(62));
    expect(reopened.record).toMatchObject({ state: "open", cooldownS: 100, openUntil: at(162) });

    const closed = await recordOutcome(t.db, key, { ok: true }, policy, at(170));
    expect(closed).toMatchObject({ changed: true, record: { state: "closed", consecutiveFailures: 0 } });

    const events = await t.db.selectFrom("run_event").select(["type", "payload"]).orderBy("id").execute();
    expect(events.map((e) => e.type)).toEqual(["source.degraded", "source.degraded", "source.recovered"]);
    expect(events[0]!.payload).toMatchObject({ key, state: "open", reason: "TIMEOUT" });
  });

  it("treats unknown keys as closed", async () => {
    expect(await checkCircuit(t.db, "dom:never-seen.cn", { failureThreshold: 1, cooldownS: 1, maxCooldownS: 1 })).toEqual({
      allowed: true,
      state: "closed",
    });
  });
});

describe.skipIf(!pgAvailable)("budget reservations", () => {
  const limits: BudgetLimits = { perRunUsd: 3, perMonthUsd: 100, warnRatio: 0.8 };

  it("never lets 8 parallel workers exceed the run cap", async () => {
    const runId = await insertRun(t.db);

    const results = await parallel(8, () =>
      reserveBudget(t.db, { runId, service: "llm:deepseek", estimatedUsd: 1, units: 1000, unitKind: "token_in" }, limits),
    );

    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, scope: "run", limitUsd: 3 });
    expect(results.filter((r) => r.ok && r.warn === "run")).toHaveLength(1);
  });

  it("frees capacity on release and charges the real cost on commit", async () => {
    const runId = await insertRun(t.db);
    const request = { runId, service: "llm:openai", estimatedUsd: 2, units: 1, unitKind: "request" };
    const first = await reserveBudget(t.db, request, limits);
    expect(await reserveBudget(t.db, request, limits)).toMatchObject({ ok: false });

    if (!first.ok) throw new Error("expected a reservation");
    await releaseBudget(t.db, first.reservationId);
    const second = await reserveBudget(t.db, request, limits);
    if (!second.ok) throw new Error("expected a reservation after release");
    await commitBudget(t.db, second.reservationId, 0.5, 1234);
    await commitBudget(t.db, second.reservationId, 9, 1); // settling twice changes nothing

    const row = await t.db.selectFrom("api_usage").selectAll().where("id", "=", String(second.reservationId)).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "committed", cost_usd: "0.500000", units: "1234" });
  });

  it("caps the month across runs and groups services by prefix", async () => {
    const tight = { ...limits, perMonthUsd: 0.1 };
    const serp = await reserveBudget(t.db, { runId: null, service: "serp:dataforseo:baidu", estimatedUsd: 0.1, units: 1, unitKind: "task" }, tight);
    const more = await reserveBudget(t.db, { runId: null, service: "serp:dataforseo:bing", estimatedUsd: 0.01, units: 1, unitKind: "task" }, tight);

    expect(serp.ok).toBe(true);
    expect(more).toMatchObject({ ok: false, scope: "month" });
    await expect(reserveBudget(t.db, { runId: null, service: "llm", estimatedUsd: 1, units: 1, unitKind: "x" }, limits)).rejects.toThrow(
      /<group>:<detail>/,
    );
  });

  it("releases reservations left behind by crashed workers", async () => {
    const stale = await t.db
      .insertInto("api_usage")
      .values({ service: "llm:x", units: 1, unit_kind: "x", cost_usd: 1, status: "reserved", created_at: new Date(Date.now() - 7_200_000) })
      .returning("id")
      .executeTakeFirstOrThrow();

    expect(await releaseStaleReservations(t.db)).toBeGreaterThanOrEqual(1);
    const row = await t.db.selectFrom("api_usage").select("status").where("id", "=", stale.id).executeTakeFirstOrThrow();
    expect(row.status).toBe("released");
  });
});

describe.skipIf(!pgAvailable)("evidence outbox and extract leases", () => {
  const evidence = (runId: number): EvidenceRecord => ({
    runId,
    rawHitId: null,
    parentId: null,
    sourceType: "website",
    url: "https://a.cn/",
    finalUrl: "https://a.cn/",
    domain: "a.cn",
    httpStatus: 200,
    renderMode: "http",
    egress: "sg",
    fetchedAt: new Date(),
  });
  const blob = {
    sha256: "ab".repeat(32),
    contentType: "text/html",
    charset: "utf-8",
    byteSize: 10,
    textChars: 5,
    keyRaw: `evidence/ab/${"ab".repeat(32)}/page.html.gz`,
    keyText: null,
  };

  it("stores each content hash once and tracks the upload", async () => {
    const runId = await insertRun(t.db);

    const first = await recordEvidence(t.db, evidence(runId), blob);
    const again = await recordEvidence(t.db, evidence(runId), blob);

    expect([first.newBlob, again.newBlob]).toEqual([true, false]);
    expect(again.evidenceId).toBeGreaterThan(first.evidenceId);
    expect(await stalePendingUploads(t.db, 0, 10)).toContain(blob.sha256);
    await markBlobUploaded(t.db, blob.sha256);
    expect(await blobUploadStatus(t.db, blob.sha256)).toBe("uploaded");
    expect(await stalePendingUploads(t.db, 0, 10)).not.toContain(blob.sha256);
  });

  it("leases disjoint batches to parallel flushes and re-leases after expiry", async () => {
    const runId = await insertRun(t.db);
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) {
      const { evidenceId } = await recordEvidence(t.db, evidence(runId), null);
      ids.push(evidenceId);
      await enqueueExtract(t.db, runId, evidenceId);
    }
    await enqueueExtract(t.db, runId, ids[0]!); // duplicate enqueue is ignored

    const [a, b] = await Promise.all([leaseExtract(t.db, runId, 3, 600), leaseExtract(t.db, runId, 3, 600)]);
    expect(new Set([...a!, ...b!]).size).toBe(5);
    expect(a!.filter((id) => b!.includes(id))).toEqual([]);
    expect(await leaseExtract(t.db, runId, 3, 600)).toEqual([]);

    await t.db.updateTable("extract_pending").set({ leased_until: new Date(Date.now() - 1_000) }).where("evidence_id", "=", String(ids[4])).execute();
    expect(await leaseExtract(t.db, runId, 3, 600)).toEqual([ids[4]]);

    await completeExtract(t.db, runId, ids.slice(0, 4));
    expect(await countExtractPending(t.db, runId)).toBe(1);
  });
});

describe.skipIf(!pgAvailable)("llm call cache and secrets", () => {
  const call = (status: LlmCallRecord["status"], response: unknown): LlmCallRecord => ({
    cacheKey: "k1",
    task: "extract",
    provider: "deepseek",
    model: "deepseek-chat",
    promptVer: "extract@v1",
    schemaVer: "1",
    inputSha256: "f".repeat(64),
    status,
    response,
    droppedFields: null,
    error: status === "ok" ? null : "boom",
    tokensIn: 10,
    tokensOut: 5,
    costUsd: 0.001,
    latencyMs: 100,
    runId: null,
  });

  it("caches only ok answers and never overwrites them", async () => {
    const failedId = await saveCall(t.db, call("error", null));
    expect(await findCachedCall(t.db, "k1")).toBeNull();

    const okId = await saveCall(t.db, call("ok", { a: 1 }));
    const keptId = await saveCall(t.db, call("invalid", { a: 2 }));

    expect(okId).toBe(failedId);
    expect(keptId).toBe(okId);
    expect(await findCachedCall(t.db, "k1")).toEqual({ id: okId, response: { a: 1 }, droppedFields: [] });
  });

  it("stores and replaces sealed secrets", async () => {
    const sealed = { ciphertext: Buffer.from("abc"), nonce: Buffer.alloc(12, 1), keyVersion: 1 };
    await storeSealedSecret(t.db, "deepseek", sealed, null);
    await storeSealedSecret(t.db, "deepseek", { ...sealed, keyVersion: 2 }, null);

    expect(await loadSealedSecret(t.db, "deepseek")).toEqual({ ...sealed, keyVersion: 2 });
    expect(await loadSealedSecret(t.db, "nobody")).toBeNull();
  });
});
