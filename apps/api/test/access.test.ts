import { EventHub } from "../src/events/hub.ts";
import { readDefaultConfigs, seedConfigVersions, createReferenceList, activateReferenceList, createUser } from "@sourcinghub/db";
import { createTestDatabase, insertRun, pgAvailable } from "@sourcinghub/db/testing";
import { buildApp } from "../src/app.ts";
import { authParts, type AppContext } from "../src/context.ts";
import { hashPassword } from "../src/auth/tokens.ts";
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { AccessTokens } from "../src/auth/tokens.ts";
import { hasRole } from "../src/auth/authorize.ts";

const user = { id: 1, email: "test@example.org", isActive: true, role: "operator" as const, createdAt: new Date() };

test("registration role cannot administer accounts", () => {
  expect(hasRole(user, "admin")).toBe(false);
  expect(hasRole({ ...user, role: "admin" }, "admin")).toBe(true);
});

test("rejects invalid and expired access tokens", async () => {
  const tokens = new AccessTokens(randomUUID(), 0);
  expect(await tokens.verify("invalid")).toBeNull();
  expect(await tokens.verify(await tokens.sign(user))).toBeNull();
});

test.skipIf(!pgAvailable)("login, tenant isolation, admin access and revocation", async () => {
  const store = await createTestDatabase();
  try {
    const { db } = store;
    await seedConfigVersions(db, readDefaultConfigs("../../config/defaults"));
    const settings = { JWT_SECRET: randomUUID(), ACCESS_TOKEN_TTL_S: 300, REFRESH_TOKEN_TTL_DAYS: 1, PUBLIC_BASE_URL: "http://localhost" } as AppContext["settings"];
    const app = await buildApp({ context: { db, settings, events: new EventHub(store.pool, db), ...authParts(settings) } as AppContext });
    try {
      const password = randomUUID();
      const passwordHash = await hashPassword(password);
      const payload = { email: user.email, password, role: "admin" };
      expect((await app.inject({ method: "POST", url: "/api/v1/auth/register", payload })).statusCode).toBe(422);
      const login = async (role: "admin" | "operator") => {
        const email = role + "@example.org";
        const account = await createUser(db, { email, passwordHash, role });
        const response = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password } });
        expect(response.statusCode).toBe(200);
        return { id: account.id, headers: { authorization: "Bearer " + response.json().access_token } };
      };
      const admin = await login("admin");
      const member = await login("operator");
      const owner = await createUser(db, { email: "owner@example.org", passwordHash, role: "operator" });
      const run = await insertRun(db);
      await db.updateTable("run").set({ created_by: String(owner.id) }).where("id", "=", String(run)).execute();
      const get = (path: string, actor = member) => app.inject({ method: "GET", url: "/api/v1/" + path, headers: actor.headers });
      expect((await get("users")).statusCode).toBe(403);
      expect((await get("runs/" + run)).statusCode).toBe(404);
      expect((await get("human-tasks")).statusCode).toBe(200);
      expect((await get("runs/" + run + "/exports")).statusCode).toBe(403);
      for (const action of ["cancel", "recompute", "retry-blocked"]) {
        expect((await app.inject({ method: "POST", url: "/api/v1/runs/" + run + "/" + action, headers: member.headers })).statusCode).toBe(403);
      }
      const lists = [];
      for (const account of [owner, member]) {
        const list = await createReferenceList(db, { createdBy: account.id, label: "private", items: [] });
        lists.push(list.listId);
        await db.transaction().execute(tx => activateReferenceList(tx, list.listId, account.id));
      }
      expect((await get("reference-lists")).json()).toEqual([expect.objectContaining({ id: lists[1], is_active: true })]);
      expect((await get("reference-lists/" + lists[0] + "/items")).statusCode).toBe(404);
      expect((await get("reference-lists/" + lists[1] + "/items")).statusCode).toBe(200);
      expect((await db.selectFrom("reference_list").select("id").where("is_active", "=", true).execute())).toHaveLength(2);
      for (const path of ["runs", "reference-lists", "human-tasks", "schedules", "api-keys"]) {
        expect((await get(path, admin)).statusCode, path).toBe(403);
      }
      for (const path of ["runs", "runs/keyword-preview", "runs/excel-preview", "runs/excel-batch", "schedules", "reference-lists"]) {
        const response = await app.inject({ method: "POST", url: "/api/v1/" + path, headers: admin.headers });
        expect(response.statusCode, path).toBe(403);
      }
      expect((await get("runs")).statusCode).toBe(200);
      const users = await get("users", admin);
      expect(users.statusCode).toBe(200);
      expect(users.json()).toContainEqual(expect.objectContaining({ id: owner.id, email_verified: true, run_counts: { queued: 1 } }));
      const lock = (id: number) => app.inject({ method: "PATCH", url: "/api/v1/users/" + id, headers: admin.headers, payload: { is_active: false } });
      expect((await app.inject({ method: "PATCH", url: "/api/v1/users/" + admin.id, headers: admin.headers, payload: { role: "operator" } })).statusCode).toBe(403);
      expect((await lock(admin.id)).statusCode).toBe(409);
      expect((await lock(member.id)).statusCode).toBe(200);
      expect((await get("me")).statusCode).toBe(401);
    } finally { await app.close(); }
  } finally { await store.drop(); }
}, 20000);
