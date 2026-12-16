import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { approveProxy, deleteProxy, disableProxy, getProxyByLabel, listProxies, recordProxyCheck, renameProxy, saveProxy, setProxySecret } from "../src/index.ts";
import { createTestDatabase, pgAvailable, type TestDatabase } from "./support.ts";

let t: TestDatabase;
beforeAll(async () => { if (pgAvailable) t = await createTestDatabase(); });
afterAll(async () => { await t?.drop(); });

const sealed = { ciphertext: Buffer.from("c"), nonce: Buffer.alloc(12, 1), keyVersion: 1 };

describe.skipIf(!pgAvailable)("proxies (HĐ 6.4)", () => {
  it("are tested, then approved with Bên A's reference; saving again asks for a new approval", async () => {
    const id = await saveProxy(t.db, { label: "gz", scheme: "http", host: "gz.proxy.cn", port: 8080, username: "u" });
    await setProxySecret(t.db, id, sealed);
    expect(await getProxyByLabel(t.db, "gz")).toMatchObject({ id, status: "untested", enabled: false, approvalRef: null, sealed: { keyVersion: 1 } });

    // The table itself refuses a proxy turned on without an approval.
    await expect(t.db.updateTable("proxy").set({ enabled: true }).where("id", "=", String(id)).execute()).rejects.toThrow();

    await recordProxyCheck(t.db, id, { ok: true, exitIp: "203.0.113.7", country: "CN", latencyMs: 180 });
    await approveProxy(t.db, id, { ref: "Email chị A 22/10/2026", userId: null });
    expect(await getProxyByLabel(t.db, "gz")).toMatchObject({ status: "ok", exitIp: "203.0.113.7", country: "CN", enabled: true, approvalRef: "Email chị A 22/10/2026" });

    expect(await saveProxy(t.db, { label: "gz", scheme: "http", host: "other.proxy.cn", port: 3128, username: null })).toBe(id);
    expect(await getProxyByLabel(t.db, "gz")).toMatchObject({ host: "other.proxy.cn", status: "untested", enabled: false, approvalRef: null, sealed: null });

    await recordProxyCheck(t.db, id, { ok: false, error: "Connect Timeout" });
    await disableProxy(t.db, id);
    expect((await listProxies(t.db)).map((p) => [p.label, p.status, p.enabled, p.lastError, p.assignedProfiles])).toEqual([["gz", "error", false, "Connect Timeout", 0]]);

    const other = await saveProxy(t.db, { label: "hk", scheme: "socks5", host: "hk.proxy", port: 1080, username: null });
    expect(await renameProxy(t.db, other, "gz")).toBe(false);
    expect(await renameProxy(t.db, other, "hk-1")).toBe(true);
    expect(await deleteProxy(t.db, other)).toBe(true);
    expect((await listProxies(t.db)).map((p) => p.label)).toEqual(["gz"]);
  });
});
