import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRun, createUser, excelBatchMustWait } from "../src/index.ts";
import { createTestDatabase, pgAvailable, type TestDatabase } from "./support.ts";
let t: TestDatabase;
beforeAll(async () => { if (pgAvailable) t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });
describe.skipIf(!pgAvailable)("Excel batch ordered slots", () => {
  it("allows only the configured earliest rows and advances after failures/completion/cancellation", async () => {
    const user = await createUser(t.db, { email: "batch@test.cn", passwordHash: "hash", role: "operator" });
    const batchId = randomUUID();
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) ids.push(await createRun(t.db, { brandKeys: ["b"], cityKey: "4401", supplierTypes: ["wholesaler"], sources: ["baidu"], createdBy: user.id,
      criteria: { excel_batch: { id: batchId, max_concurrent: 2 } } }));
    expect(await Promise.all(ids.map(id => excelBatchMustWait(t.db, id)))).toEqual([false, false, true, true, true]);
    await t.db.updateTable("run").set({ status: "failed" }).where("id", "=", String(ids[0])).execute();
    expect(await excelBatchMustWait(t.db, ids[2]!)).toBe(false);
    expect(await excelBatchMustWait(t.db, ids[3]!)).toBe(true);
    await t.db.updateTable("run").set({ status: "completed_with_pending" }).where("id", "=", String(ids[1])).execute();
    expect(await excelBatchMustWait(t.db, ids[3]!)).toBe(false);
    await t.db.updateTable("run").set({ status: "cancelled" }).where("id", "=", String(ids[2])).execute();
    expect(await excelBatchMustWait(t.db, ids[4]!)).toBe(false);
  });
});
