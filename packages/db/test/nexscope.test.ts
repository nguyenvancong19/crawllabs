import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createTestDatabase, pgAvailable, type TestDatabase } from "./support.ts";
import { createRun, insertQueries, startRun, reserveNexscope, receiveNexscope } from "../src/index.ts";

describe.skipIf(!pgAvailable)("Nexscope durable reservations (isolated PostgreSQL)", () => {
  let t: TestDatabase;
  beforeAll(async () => { t = await createTestDatabase(); });
  afterAll(async () => { await t?.drop(); });
  async function inputs(account: string) {
    const runId = await createRun(t.db, { brandKeys: ["brand"], cityKey: "4401", supplierTypes: ["wholesaler"], sources: ["alibaba1688"] });
    await startRun(t.db, runId, "a".repeat(64));
    const qs = await insertQueries(t.db, runId, [1,2].map(n => ({ source: "alibaba1688", text: `口红${n}`, textSha256: String(n).repeat(64), origin: "extra" as const })));
    return qs.map(q => ({ runId, queryId: q.id, page: 1, credentialHash: account, maxQueries: 3, maxShops: 100 }));
  }
  it("allows only one concurrent request across runs sharing a key", async () => {
    const a = (await inputs("account-concurrent"))[0]!, b = (await inputs("account-concurrent"))[0]!;
    const results = await Promise.all([reserveNexscope(t.db, a), reserveNexscope(t.db, b)]);
    expect(results.map(r => r.kind).sort()).toEqual(["ready", "wait"]);
  });
  it("reuses a receipt after restart without reserving another request", async () => {
    const input = (await inputs("account-replay"))[0]!;
    const first = await reserveNexscope(t.db, input);
    if (first.kind !== "ready") throw new Error("missing reservation");
    await receiveNexscope(t.db, first.id, { products: [], credits: 19 }, 19);
    expect(await reserveNexscope(t.db, input)).toMatchObject({ kind: "existing", receipt: { status: "received" } });
    const rows = await sql<{ n: number }>`SELECT count(*)::int AS n FROM nexscope_request WHERE run_id=${input.runId}`.execute(t.db);
    expect(rows.rows[0]!.n).toBe(1);
  });
  it("does not resend an abandoned in-flight request", async () => {
    const input = (await inputs("account-crash"))[0]!;
    await reserveNexscope(t.db, input);
    await sql`UPDATE nexscope_request SET created_at=now()-interval '5 minutes' WHERE run_id=${input.runId}`.execute(t.db);
    expect(await reserveNexscope(t.db, input)).toEqual({ kind: "stop", reason: "AMBIGUOUS_SUBMIT" });
  });
  it("continues with missing credit and ignores old daily limits", async () => {
    const inputsForRun = await inputs("account-no-credit");
    const first = await reserveNexscope(t.db, inputsForRun[0]!);
    if (first.kind !== "ready") throw new Error("missing reservation");
    await receiveNexscope(t.db, first.id, { products: [], credits: null }, null);
    await sql`UPDATE nexscope_request SET created_at=now()-interval '10 seconds' WHERE id=${first.id}`.execute(t.db);
    expect(await reserveNexscope(t.db, inputsForRun[1]!)).toMatchObject({ kind: "ready" });
  });
  it("enforces query count atomically and does not alter DataForSEO accounting", async () => {
    const inputsForRun = await inputs("account-budget");
    const first = await reserveNexscope(t.db, { ...inputsForRun[0]!, maxQueries: 1 });
    if (first.kind !== "ready") throw new Error("missing reservation");
    await receiveNexscope(t.db, first.id, { products: [], credits: 19 }, 19);
    expect(await reserveNexscope(t.db, { ...inputsForRun[1]!, maxQueries: 1 })).toEqual({ kind: "stop", reason: "URL_QUOTA_REACHED" });
    expect(await t.db.selectFrom("api_usage").selectAll().execute()).toEqual([]);
    expect(await t.db.selectFrom("rate_bucket").selectAll().execute()).toEqual([]);
  });
});

