import { createHash } from "node:crypto";

import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  acquireProfileLease,
  claimTask,
  listHumanTasks,
  stillClaimedBy,
  updateUser,
  consumeVncToken,
  createProfile,
  createUser,
  endCooldowns,
  expireProfileLeases,
  expireTasks,
  getProfile,
  openProfileTask,
  recordHostHeartbeat,
  recordSessionCheck,
  releaseProfileLease,
  releaseTask,
  resolveTask,
  setProfileStatus,
  upsertHost,
} from "../src/index.ts";
import { insertRun, createTestDatabase, pgAvailable, type TestDatabase } from "./support.ts";

let t: TestDatabase;
const LIMITS = { pages_per_hour: 120, delay_s: [8, 25] as [number, number], max_shops_per_query: 20, active_hours: null };
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

beforeAll(async () => {
  if (!pgAvailable) return;
  t = await createTestDatabase();
  await upsertHost(t.db, { id: "sg", baseUrl: "http://agent:8788", tokenHash: sha("token"), capacity: 4 });
  await recordHostHeartbeat(t.db, "sg", { status: "online", running: 0, version: "test" });
});

afterAll(async () => {
  await t?.drop();
});

async function readyProfile(account: string): Promise<number> {
  const id = await t.db.transaction().execute((tx) =>
    createProfile(tx, { site: "alibaba1688", label: account, accountLabel: account, hostId: "sg", locale: "zh-CN", timezone: "Asia/Shanghai", limits: LIMITS }),
  );
  await recordSessionCheck(t.db, id, true, "test");
  return id;
}

describe.skipIf(!pgAvailable)("profile lease (plan v2 §5.5)", () => {
  it("never substitutes another account when a checkpoint requires a busy profile", async () => {
    const required = await readyProfile("pinned"), other = await readyProfile("available");
    expect(await acquireProfileLease(t.db, { site: "alibaba1688", jobId: 801, requiredId: required, leaseS: 600 })).toMatchObject({ id: required });
    expect(await acquireProfileLease(t.db, { site: "alibaba1688", jobId: 802, requiredId: required, leaseS: 600 })).toBeNull();
    expect((await getProfile(t.db, other))?.status).toBe("ready");
    await setProfileStatus(t.db, required, "disabled"); await setProfileStatus(t.db, other, "disabled");
  });
  it("gives a single ready profile to exactly one of five concurrent jobs", async () => {
    const id = await readyProfile("acc-1");
    const results = await Promise.all([1, 2, 3, 4, 5].map((jobId) => acquireProfileLease(t.db, { site: "alibaba1688", jobId, leaseS: 600 })));
    const winners = results.filter((r) => r !== null);
    expect(winners).toHaveLength(1);
    expect(winners[0]!.id).toBe(id);
    expect((await getProfile(t.db, id))?.status).toBe("busy");
    await setProfileStatus(t.db, id, "disabled");
  });

  it("returns a profile whose lease expired (dead worker)", async () => {
    const id = await readyProfile("acc-2");
    expect(await acquireProfileLease(t.db, { site: "alibaba1688", jobId: 10, leaseS: 600 })).toMatchObject({ id });
    await t.db.updateTable("browser_profile").set({ lease_expires_at: sql`now() - interval '1 second'` }).where("id", "=", String(id)).execute();
    expect(await expireProfileLeases(t.db)).toEqual([id]);
    expect((await getProfile(t.db, id))?.status).toBe("ready");
    await setProfileStatus(t.db, id, "disabled");
  });

  it("cools a profile down after two CAPTCHAs in a row, then brings it back", async () => {
    const id = await readyProfile("acc-3");
    const policy = { captchasBeforeCooldown: 2, cooldownS: 60 };
    await acquireProfileLease(t.db, { site: "alibaba1688", jobId: 20, leaseS: 600 });
    expect(await releaseProfileLease(t.db, { profileId: id, jobId: 20, outcome: "captcha", pages: 3, ...policy })).toBe("needs_login");
    // A person resolves the first challenge before the profile can be leased again.
    await setProfileStatus(t.db, id, "ready");
    await acquireProfileLease(t.db, { site: "alibaba1688", jobId: 21, leaseS: 600 });
    expect(await releaseProfileLease(t.db, { profileId: id, jobId: 21, outcome: "captcha", pages: 1, ...policy })).toBe("cooling_down");
    expect(await acquireProfileLease(t.db, { site: "alibaba1688", jobId: 22, leaseS: 600 })).toBeNull();
    expect((await getProfile(t.db, id))?.pagesToday).toBe(4);

    await t.db.updateTable("browser_profile").set({ cooldown_until: sql`now() - interval '1 second'` }).where("id", "=", String(id)).execute();
    expect(await endCooldowns(t.db)).toEqual([id]);
    // Only the lease holder may release.
    await acquireProfileLease(t.db, { site: "alibaba1688", jobId: 23, leaseS: 600 });
    expect(await releaseProfileLease(t.db, { profileId: id, jobId: 99, outcome: "ok", ...policy })).toBeNull();
    expect(await releaseProfileLease(t.db, { profileId: id, jobId: 23, outcome: "login_required", ...policy })).toBe("needs_login");
    await setProfileStatus(t.db, id, "disabled");
  });

  it("prefers the checkpoint's profile over the least recently used one", async () => {
    const older = await readyProfile("acc-4");
    const preferred = await readyProfile("acc-5");
    await t.db.updateTable("browser_profile").set({ last_used_at: sql`now() - interval '1 hour'` }).where("id", "=", String(older)).execute();
    await t.db.updateTable("browser_profile").set({ last_used_at: sql`now()` }).where("id", "=", String(preferred)).execute();
    expect((await acquireProfileLease(t.db, { site: "alibaba1688", jobId: 30, preferId: preferred, leaseS: 600 }))?.id).toBe(preferred);
    expect((await acquireProfileLease(t.db, { site: "alibaba1688", jobId: 31, leaseS: 600 }))?.id).toBe(older);
  });

  it("never leases from an offline host", async () => {
    await recordHostHeartbeat(t.db, "sg", { status: "offline" });
    await t.db.updateTable("browser_profile").set({ status: "ready", lease_job_id: null, lease_expires_at: null }).where("status", "=", "busy").execute();
    expect(await acquireProfileLease(t.db, { site: "alibaba1688", jobId: 40, leaseS: 600 })).toBeNull();
    await recordHostHeartbeat(t.db, "sg", { status: "online", running: 0 });
  });
});

describe.skipIf(!pgAvailable)("human tasks for profiles", () => {
  it("limits operator screens and inbox to owned runs", async () => {
    const profileId = await readyProfile("private");
    const user = await createUser(t.db, { email: "private@example.org", passwordHash: "x", role: "operator" });
    const runId = await insertRun(t.db);
    const expiresAt = new Date(Date.now() + 60_000);
    const task = await openProfileTask(t.db, { profileId, runId, kind: "captcha", reason: "test", expiresAt });
    await claimTask(t.db, { taskId: task.id, userId: user.id, tokenHash: sha("private"), tokenExpiresAt: expiresAt });
    expect(await stillClaimedBy(t.db, task.id, user.id)).toBe(false);
    expect(await listHumanTasks(t.db, { createdBy: user.id })).toHaveLength(0);
    await t.db.updateTable("run").set({ created_by: String(user.id) }).where("id", "=", String(runId)).execute();
    expect(await stillClaimedBy(t.db, task.id, user.id)).toBe(true);
    expect(await listHumanTasks(t.db, { createdBy: user.id })).toHaveLength(1);
    await resolveTask(t.db, task.id, user.id, false);
  });

  it("keeps one open task per profile, lets one person claim it and spends VNC tokens once", async () => {
    const profileId = await readyProfile("acc-6");
    const alice = await createUser(t.db, { email: "alice@example.com", passwordHash: "x", role: "admin" });
    const bob = await createUser(t.db, { email: "bob@example.com", passwordHash: "x", role: "operator" });
    const expiresAt = new Date(Date.now() + 3_600_000);
    const first = await openProfileTask(t.db, { profileId, kind: "login_1688", reason: "first login", expiresAt, queryLogIds: [] });
    const again = await openProfileTask(t.db, { profileId, kind: "captcha", reason: "captcha", expiresAt });
    expect(first.opened).toBe(true);
    expect(again).toMatchObject({ id: first.id, kind: "captcha", reason: "captcha", opened: false });

    const tokenExp = new Date(Date.now() + 900_000);
    expect(await claimTask(t.db, { taskId: first.id, userId: alice.id, tokenHash: sha("a1"), tokenExpiresAt: tokenExp })).toMatchObject({ kind: "claimed" });
    expect(await claimTask(t.db, { taskId: first.id, userId: bob.id, tokenHash: sha("b1"), tokenExpiresAt: tokenExp })).toEqual({ kind: "taken", byEmail: "alice@example.com" });
    expect(await consumeVncToken(t.db, profileId, sha("a1"))).toBe(alice.id);
    expect(await consumeVncToken(t.db, profileId, sha("a1"))).toBeNull();
    expect(await stillClaimedBy(t.db, first.id, alice.id)).toBe(true);
    await updateUser(t.db, alice.id, { role: "operator" });
    expect(await stillClaimedBy(t.db, first.id, alice.id)).toBe(false);
    // Re-claiming one's own task rotates the token.
    await claimTask(t.db, { taskId: first.id, userId: alice.id, tokenHash: sha("a2"), tokenExpiresAt: tokenExp });
    expect(await consumeVncToken(t.db, profileId, sha("a2"))).toBe(alice.id);

    expect(await releaseTask(t.db, first.id, bob.id)).toBeNull();
    expect((await releaseTask(t.db, first.id, alice.id))?.status).toBe("open");
    // Only the claimer resolves; an admin may close an unclaimed task.
    expect(await resolveTask(t.db, first.id, bob.id)).toBeNull();
    expect((await resolveTask(t.db, first.id, bob.id, true))?.status).toBe("done");
    expect(await resolveTask(t.db, first.id, bob.id, true)).toBeNull();
  });

  it("expires overdue tasks", async () => {
    const profileId = await readyProfile("acc-7");
    const task = await openProfileTask(t.db, { profileId, kind: "login_1688", reason: "x", expiresAt: new Date(Date.now() - 1_000) });
    expect((await expireTasks(t.db)).map((x) => x.id)).toEqual([task.id]);
  });
});
