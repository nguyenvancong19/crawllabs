/**
 * Human tasks for browser profiles (SAD 04 §4.6, ADR 0005, plan v2 Bước 9): one open login/CAPTCHA
 * task per profile, claimed by one person at a time, with a one-use VNC token for the handshake.
 */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";
import { appendRunEvent } from "./run-events.ts";

export type TaskKind = "login_1688" | "captcha" | "registry_lookup";
export type TaskStatus = "open" | "claimed" | "done" | "expired" | "cancelled";

export interface TaskRecord {
  readonly id: number;
  readonly kind: TaskKind;
  readonly status: TaskStatus;
  readonly runId: number | null;
  readonly profileId: number | null;
  readonly supplierId: number | null;
  readonly queryLogIds: readonly number[];
  readonly reason: string | null;
  readonly claimedBy: number | null;
  readonly claimedByEmail: string | null;
  readonly claimedAt: Date | null;
  readonly expiresAt: Date | null;
  readonly createdAt: Date;
}

function tasksQuery(db: Executor) {
  return db
    .selectFrom("human_task as t")
    .leftJoin("app_user as u", "u.id", "t.claimed_by")
    .select([
      "t.id",
      "t.kind",
      "t.status",
      "t.run_id",
      "t.browser_profile_id",
      "t.supplier_id",
      "t.query_log_ids",
      "t.reason",
      "t.claimed_by",
      "u.email",
      "t.claimed_at",
      "t.expires_at",
      "t.created_at",
    ]);
}

const toTask = (r: Awaited<ReturnType<ReturnType<typeof tasksQuery>["execute"]>>[number]): TaskRecord => ({
  id: Number(r.id),
  kind: r.kind as TaskKind,
  status: r.status as TaskStatus,
  runId: r.run_id === null ? null : Number(r.run_id),
  profileId: r.browser_profile_id === null ? null : Number(r.browser_profile_id),
  supplierId: r.supplier_id === null ? null : Number(r.supplier_id),
  queryLogIds: r.query_log_ids.map(Number),
  reason: r.reason,
  claimedBy: r.claimed_by === null ? null : Number(r.claimed_by),
  claimedByEmail: r.email,
  claimedAt: r.claimed_at,
  expiresAt: r.expires_at,
  createdAt: r.created_at,
});

export async function getTask(db: Executor, id: number): Promise<TaskRecord | null> {
  const row = await tasksQuery(db).where("t.id", "=", String(id)).executeTakeFirst();
  return row ? toTask(row) : null;
}

async function emit(db: Executor, type: string, task: Pick<TaskRecord, "id" | "kind" | "runId" | "profileId" | "supplierId" | "expiresAt">): Promise<void> {
  await appendRunEvent(db, task.runId, {
    type,
    task_id: task.id,
    kind: task.kind,
    run_id: task.runId,
    browser_profile_id: task.profileId,
    supplier_id: task.supplierId,
    expires_at: task.expiresAt?.toISOString() ?? null,
  });
}

/**
 * The open login/CAPTCHA task of a profile, created if there is none. Queries waiting on it are
 * appended (they resume when the task is resolved).
 */
export async function openProfileTask(
  db: Executor,
  input: { profileId: number; kind: "login_1688" | "captcha"; reason: string; expiresAt: Date; runId?: number | null; queryLogIds?: readonly number[] },
): Promise<TaskRecord & { readonly opened: boolean }> {
  const waiting = (input.queryLogIds ?? []).map(String);
  const existing = await db
    .updateTable("human_task")
    // The open task describes the latest situation (a login page now, a CAPTCHA later…).
    .set({
      kind: input.kind,
      reason: input.reason,
      query_log_ids: sql`coalesce((SELECT array_agg(DISTINCT q) FROM unnest(query_log_ids || ${waiting}::bigint[]) q), '{}')`,
    })
    .where("browser_profile_id", "=", String(input.profileId))
    .where("kind", "in", ["login_1688", "captcha"])
    .where("status", "in", ["open", "claimed"])
    .returning("id")
    .executeTakeFirst();
  if (existing) return { ...(await getTask(db, Number(existing.id)))!, opened: false };
  const row = await db
    .insertInto("human_task")
    .values({
      kind: input.kind,
      browser_profile_id: input.profileId,
      run_id: input.runId ?? null,
      query_log_ids: waiting,
      reason: input.reason,
      expires_at: input.expiresAt,
    })
    // Another check opened it concurrently (one open task per profile): use that one.
    .onConflict((oc) => oc.column("browser_profile_id").where("kind", "in", ["login_1688", "captcha"]).where("status", "in", ["open", "claimed"]).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (!row) return openProfileTask(db, input);
  const task = (await getTask(db, Number(row.id)))!;
  await emit(db, "human_task.opened", task);
  return { ...task, opened: true };
}

export type ClaimResult =
  | { readonly kind: "claimed"; readonly task: TaskRecord }
  | { readonly kind: "taken"; readonly byEmail: string | null }
  | { readonly kind: "closed"; readonly status: TaskStatus };

/** Claims an open task (or re-claims one's own, rotating the VNC token). */
export async function claimTask(db: Executor, input: { taskId: number; userId: number; tokenHash: string | null; tokenExpiresAt: Date | null }): Promise<ClaimResult> {
  const current = await db.selectFrom("human_task").select(["status", "claimed_by"]).where("id", "=", String(input.taskId)).forUpdate().executeTakeFirst();
  if (!current) return { kind: "closed", status: "cancelled" };
  if (current.status !== "open" && current.status !== "claimed") return { kind: "closed", status: current.status as TaskStatus };
  if (current.status === "claimed" && Number(current.claimed_by) !== input.userId) {
    const by = await db.selectFrom("app_user").select("email").where("id", "=", current.claimed_by!).executeTakeFirst();
    return { kind: "taken", byEmail: by?.email ?? null };
  }
  await db
    .updateTable("human_task")
    .set({
      status: "claimed",
      claimed_by: input.userId,
      claimed_at: current.status === "open" ? sql`now()` : sql`claimed_at`,
      vnc_token_hash: input.tokenHash,
      vnc_token_exp: input.tokenExpiresAt,
    })
    .where("id", "=", String(input.taskId))
    .execute();
  const task = (await getTask(db, input.taskId))!;
  if (current.status === "open") await emit(db, "human_task.claimed", task);
  return { kind: "claimed", task };
}

/** claimed → open (the claimer, or anyone when `force`). */
export async function releaseTask(db: Executor, taskId: number, userId: number, force = false): Promise<TaskRecord | null> {
  let query = db
    .updateTable("human_task")
    .set({ status: "open", claimed_by: null, claimed_at: null, vnc_token_hash: null, vnc_token_exp: null })
    .where("id", "=", String(taskId))
    .where("status", "=", "claimed");
  if (!force) query = query.where("claimed_by", "=", String(userId));
  const result = await query.executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return null;
  const task = (await getTask(db, taskId))!;
  await emit(db, "human_task.released", task);
  return task;
}

/**
 * Marks the task done. Only its claimer may do so, or an admin (`asAdmin`) — checked in the same
 * UPDATE, so a release + re-claim by someone else in the meantime makes this a no-op.
 */
export async function resolveTask(db: Executor, taskId: number, userId: number, asAdmin = false): Promise<TaskRecord | null> {
  let query = db
    .updateTable("human_task")
    .set({ status: "done", resolved_by: userId, resolved_at: sql`now()`, vnc_token_hash: null, vnc_token_exp: null })
    .where("id", "=", String(taskId));
  query = asAdmin ? query.where("status", "in", ["open", "claimed"]) : query.where("status", "=", "claimed").where("claimed_by", "=", String(userId));
  const result = await query.executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return null;
  const task = (await getTask(db, taskId))!;
  await emit(db, "human_task.resolved", task);
  return task;
}

/** Open/claimed tasks past their deadline become `expired`. */
export async function expireTasks(db: Executor): Promise<TaskRecord[]> {
  const rows = await db
    .updateTable("human_task")
    .set({ status: "expired", vnc_token_hash: null, vnc_token_exp: null })
    .where("status", "in", ["open", "claimed"])
    .where("expires_at", "<", sql<Date>`now()`)
    .returning("id")
    .execute();
  const tasks: TaskRecord[] = [];
  for (const row of rows) {
    const task = (await getTask(db, Number(row.id)))!;
    await emit(db, "human_task.expired", task);
    tasks.push(task);
  }
  return tasks;
}

/**
 * Spends a VNC token: valid only for the claimed task of that profile, before its expiry, once.
 * Returns the claimer's user id.
 */
export interface VncGrant {
  readonly taskId: number;
  readonly userId: number;
  readonly expiresAt: Date | null;
}

/** The claimed task a VNC token belongs to, without spending it (checked again when spent). */
export async function peekVncToken(db: Executor, profileId: number, tokenHash: string): Promise<VncGrant | null> {
  const row = await db
    .selectFrom("human_task")
    .select(["id", "claimed_by", "expires_at"])
    .where("browser_profile_id", "=", String(profileId))
    .where("status", "=", "claimed")
    .where("vnc_token_hash", "=", tokenHash)
    .where("vnc_token_exp", ">", sql<Date>`now()`)
    .executeTakeFirst();
  return row?.claimed_by ? { taskId: Number(row.id), userId: Number(row.claimed_by), expiresAt: row.expires_at } : null;
}

/** Whether the task is still claimed by that user (an open screen stays only while this holds). */
export async function stillClaimedBy(db: Executor, taskId: number, userId: number): Promise<boolean> {
  const row = await db
    .selectFrom("human_task as t")
    .innerJoin("app_user as u", "u.id", "t.claimed_by")
    .select("t.id")
    .where("t.id", "=", String(taskId))
    .where("t.status", "=", "claimed")
    .where("t.claimed_by", "=", String(userId))
    .where("u.is_active", "=", true)
    .where((eb) => eb.or([
      eb.and([eb("u.role", "=", "admin"), eb("t.run_id", "is", null)]),
      eb.and([eb("u.role", "=", "operator"), eb("t.run_id", "in", db.selectFrom("run").select("id").where("created_by", "=", String(userId)))]),
    ]))
    .where((eb) => eb.or([eb("t.expires_at", "is", null), eb("t.expires_at", ">", sql<Date>`now()`)]))
    .executeTakeFirst();
  return row !== undefined;
}

export async function consumeVncToken(db: Executor, profileId: number, tokenHash: string): Promise<number | null> {
  const row = await db
    .updateTable("human_task")
    .set({ vnc_token_hash: null })
    .where("browser_profile_id", "=", String(profileId))
    .where("status", "=", "claimed")
    .where("vnc_token_hash", "=", tokenHash)
    .where("vnc_token_exp", ">", sql<Date>`now()`)
    .returning("claimed_by")
    .executeTakeFirst();
  return row?.claimed_by ? Number(row.claimed_by) : null;
}
