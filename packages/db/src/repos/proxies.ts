/**
 * Outbound proxies (HĐ 6.4): registered and tested freely, used only once Bên A's approval is on
 * record (`approval_ref`, `approved_at`; the table refuses `enabled` without it). The password is
 * sealed like provider secrets, under the proxy's id (a rename keeps it readable).
 */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";

export type ProxyScheme = "http" | "https" | "socks5";

export interface ProxyRecord {
  readonly id: number;
  readonly label: string;
  readonly scheme: ProxyScheme;
  readonly host: string;
  readonly port: number;
  readonly username: string | null;
  readonly sealed: { readonly ciphertext: Buffer; readonly nonce: Buffer; readonly keyVersion: number } | null;
  readonly status: "untested" | "ok" | "error";
  readonly exitIp: string | null;
  readonly country: string | null;
  readonly latencyMs: number | null;
  readonly lastError: string | null;
  readonly checkedAt: Date | null;
  readonly approvalRef: string | null;
  readonly approvedAt: Date | null;
  readonly enabled: boolean;
  readonly approvedBy: string | null;
  readonly assignedProfiles: number;
}

function proxies(db: Executor) {
  return db
    .selectFrom("proxy as x")
    .leftJoin("app_user as u", "u.id", "x.approved_by")
    .select([
      "x.id", "x.label", "x.scheme", "x.host", "x.port", "x.username", "x.secret_ciphertext", "x.secret_nonce", "x.key_version", "x.status",
      "x.exit_ip", "x.country", "x.latency_ms", "x.last_error", "x.checked_at", "x.approval_ref", "x.approved_at", "x.enabled", "u.email as approved_by",
      sql<string>`(SELECT count(*) FROM browser_profile p WHERE p.proxy_id = x.id)`.as("assigned_profiles"),
    ]);
}

const toRecord = (r: Awaited<ReturnType<ReturnType<typeof proxies>["execute"]>>[number]): ProxyRecord => ({
  id: Number(r.id),
  label: r.label,
  scheme: r.scheme as ProxyScheme,
  host: r.host,
  port: r.port,
  username: r.username,
  sealed: r.secret_ciphertext && r.secret_nonce && r.key_version !== null ? { ciphertext: r.secret_ciphertext, nonce: r.secret_nonce, keyVersion: r.key_version } : null,
  status: r.status as ProxyRecord["status"],
  exitIp: r.exit_ip,
  country: r.country,
  latencyMs: r.latency_ms,
  lastError: r.last_error,
  checkedAt: r.checked_at,
  approvalRef: r.approval_ref,
  approvedAt: r.approved_at,
  enabled: r.enabled,
  approvedBy: r.approved_by,
  assignedProfiles: Number(r.assigned_profiles),
});

export interface NewProxy {
  readonly label: string;
  readonly scheme: ProxyScheme;
  readonly host: string;
  readonly port: number;
  readonly username: string | null;
}

/**
 * Adds a proxy, or replaces the address of the one with this label: it is then tested and approved
 * again, and its password must be set again (`setProxySecret`, sealed under the returned id).
 */
export async function saveProxy(db: Executor, input: NewProxy): Promise<number> {
  const values = {
    scheme: input.scheme, host: input.host, port: input.port, username: input.username,
    secret_ciphertext: null, secret_nonce: null, key_version: null,
    status: "untested", exit_ip: null, country: null, latency_ms: null, last_error: null, checked_at: null,
    approved_by: null, approved_at: null, approval_ref: null, enabled: false,
  } as const;
  const row = await db
    .insertInto("proxy")
    .values({ label: input.label, ...values })
    .onConflict((oc) => oc.column("label").doUpdateSet(values))
    .returning("id")
    .executeTakeFirstOrThrow();
  return Number(row.id);
}

export async function setProxySecret(db: Executor, id: number, sealed: ProxyRecord["sealed"]): Promise<void> {
  await db
    .updateTable("proxy")
    .set({ secret_ciphertext: sealed?.ciphertext ?? null, secret_nonce: sealed?.nonce ?? null, key_version: sealed?.keyVersion ?? null })
    .where("id", "=", String(id))
    .execute();
}

export async function listProxies(db: Executor): Promise<ProxyRecord[]> {
  return (await proxies(db).orderBy("x.label").execute()).map(toRecord);
}

export async function getProxyByLabel(db: Executor, label: string): Promise<ProxyRecord | null> {
  const row = await proxies(db).where("x.label", "=", label).executeTakeFirst();
  return row ? toRecord(row) : null;
}

export async function getProxy(db: Executor, id: number): Promise<ProxyRecord | null> {
  const row = await proxies(db).where("x.id", "=", String(id)).executeTakeFirst();
  return row ? toRecord(row) : null;
}

/** False when another proxy already has this label. */
export async function renameProxy(db: Executor, id: number, label: string): Promise<boolean> {
  const taken = await db.selectFrom("proxy").select("id").where("label", "=", label).where("id", "<>", String(id)).executeTakeFirst();
  if (taken) return false;
  await db.updateTable("proxy").set({ label }).where("id", "=", String(id)).execute();
  return true;
}

/** Profiles using it fall back to no proxy (FK ON DELETE SET NULL). */
export async function deleteProxy(db: Executor, id: number): Promise<boolean> {
  const result = await db.deleteFrom("proxy").where("id", "=", String(id)).executeTakeFirst();
  return Number(result.numDeletedRows) > 0;
}

export async function recordProxyCheck(
  db: Executor,
  id: number,
  check: { ok: true; exitIp: string; country: string | null; latencyMs: number } | { ok: false; error: string },
): Promise<void> {
  await db
    .updateTable("proxy")
    .set(check.ok
      ? { status: "ok", exit_ip: check.exitIp, country: check.country, latency_ms: check.latencyMs, last_error: null, checked_at: sql`now()` }
      : { status: "error", last_error: check.error.slice(0, 500), checked_at: sql`now()` })
    .where("id", "=", String(id))
    .execute();
}

/** Records Bên A's approval (email/Zalo reference) and turns the proxy on. */
export async function approveProxy(db: Executor, id: number, approval: { ref: string; userId: number | null }): Promise<void> {
  await db
    .updateTable("proxy")
    .set({ approval_ref: approval.ref, approved_by: approval.userId === null ? null : String(approval.userId), approved_at: sql`now()`, enabled: true })
    .where("id", "=", String(id))
    .execute();
}

export async function disableProxy(db: Executor, id: number): Promise<void> {
  await db.updateTable("proxy").set({ enabled: false }).where("id", "=", String(id)).execute();
}
