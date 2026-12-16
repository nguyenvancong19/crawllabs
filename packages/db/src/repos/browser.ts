/**
 * Browser hosts and profiles (ADR 0011, plan v2 §2.5): registration, status transitions with their
 * events, session-check history and the profile lease that 1688 jobs take (plan v2 §5.5).
 */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";
import { appendRunEvent } from "./run-events.ts";

export type ProfileStatus = "draft" | "needs_login" | "ready" | "busy" | "cooling_down" | "disabled" | "error";
export type HostStatus = "online" | "degraded" | "offline";

// ─────────────────────────── hosts ───────────────────────────

export interface HostRecord {
  readonly id: string;
  readonly baseUrl: string;
  readonly capacity: number;
  readonly running: number;
  readonly status: HostStatus;
  readonly version: string | null;
  readonly lastSeenAt: Date | null;
}

const toHost = (r: { id: string; base_url: string; capacity: number; running: number; status: string; version: string | null; last_seen_at: Date | null }): HostRecord => ({
  id: r.id,
  baseUrl: r.base_url,
  capacity: r.capacity,
  running: r.running,
  status: r.status as HostStatus,
  version: r.version,
  lastSeenAt: r.last_seen_at,
});

const HOST_COLUMNS = ["id", "base_url", "capacity", "running", "status", "version", "last_seen_at"] as const;

export async function upsertHost(db: Executor, input: { id: string; baseUrl: string; tokenHash: string; capacity: number }): Promise<HostRecord> {
  const row = await db
    .insertInto("browser_host")
    .values({ id: input.id, base_url: input.baseUrl, token_hash: input.tokenHash, capacity: input.capacity })
    .onConflict((oc) => oc.column("id").doUpdateSet({ base_url: input.baseUrl, token_hash: input.tokenHash, capacity: input.capacity }))
    .returning(HOST_COLUMNS)
    .executeTakeFirstOrThrow();
  return toHost(row);
}

export async function listHosts(db: Executor): Promise<HostRecord[]> {
  return (await db.selectFrom("browser_host").select(HOST_COLUMNS).orderBy("id").execute()).map(toHost);
}

export async function getHost(db: Executor, id: string): Promise<HostRecord | null> {
  const row = await db.selectFrom("browser_host").select(HOST_COLUMNS).where("id", "=", id).executeTakeFirst();
  return row ? toHost(row) : null;
}

export async function setHostCapacity(db: Executor, id: string, capacity: number): Promise<HostRecord | null> {
  const row = await db.updateTable("browser_host").set({ capacity }).where("id", "=", id).returning(HOST_COLUMNS).executeTakeFirst();
  return row ? toHost(row) : null;
}

/** Heartbeat result; emits `host.status_changed` when the status flips. */
export async function recordHostHeartbeat(
  db: Executor,
  id: string,
  beat: { status: HostStatus; running?: number; version?: string | null; runningProfiles?: readonly number[] },
): Promise<void> {
  // One transaction: the host row lock serialises beats, and host + profile flags change together.
  if (!db.isTransaction) return db.transaction().execute((tx) => recordHostHeartbeat(tx, id, beat));
  const before = await db.selectFrom("browser_host").select(["status", "capacity"]).where("id", "=", id).forUpdate().executeTakeFirst();
  if (!before) return;
  await db
    .updateTable("browser_host")
    .set({
      status: beat.status,
      ...(beat.running !== undefined && { running: beat.running }),
      ...(beat.version !== undefined && { version: beat.version }),
      ...(beat.status !== "offline" && { last_seen_at: sql`now()` }),
    })
    .where("id", "=", id)
    .execute();
  if (beat.runningProfiles) {
    // An empty list sets `running = false` for every profile of the host.
    const ids = beat.runningProfiles.map(String);
    await db.updateTable("browser_profile").set({ running: sql`id = ANY(${ids}::bigint[])` }).where("host_id", "=", id).execute();
  } else if (beat.status === "offline") {
    await db.updateTable("browser_profile").set({ running: false }).where("host_id", "=", id).execute();
  }
  if (before.status !== beat.status) {
    await appendRunEvent(db, null, { type: "host.status_changed", host_id: id, status: beat.status, running: beat.running ?? 0, capacity: before.capacity });
  }
}

// ─────────────────────────── profiles ───────────────────────────

export interface ProfileLimitsRecord {
  readonly pages_per_hour: number;
  readonly delay_s: readonly [number, number];
  readonly max_shops_per_query: number;
  readonly active_hours: { start: string; end: string; tz: string } | null;
}

export interface ProfileRecord {
  readonly id: number;
  readonly site: string;
  readonly label: string;
  readonly accountLabel: string;
  readonly hostId: string;
  readonly engine: string;
  readonly proxyId: number | null;
  readonly proxyLabel: string | null;
  readonly locale: string;
  readonly timezone: string;
  readonly windowSize: string;
  readonly limits: ProfileLimitsRecord;
  readonly status: ProfileStatus;
  readonly running: boolean;
  readonly displayNo: number | null;
  readonly leaseJobId: number | null;
  readonly sessionCheckedAt: Date | null;
  readonly sessionOk: boolean | null;
  readonly pagesToday: number;
  readonly openTaskCount: number;
  readonly cooldownUntil: Date | null;
  readonly consecutiveCaptchas: number;
  readonly lastUsedAt: Date | null;
  readonly lastError: string | null;
  readonly createdAt: Date;
}

function profilesQuery(db: Executor) {
  return db
    .selectFrom("browser_profile as p")
    .leftJoin("proxy as x", "x.id", "p.proxy_id")
    .select([
      "p.id",
      "p.site",
      "p.label",
      "p.account_label",
      "p.host_id",
      "p.engine",
      "p.proxy_id",
      "x.label as proxy_label",
      "p.locale",
      "p.timezone",
      "p.window_size",
      "p.limits",
      "p.status",
      "p.running",
      "p.display_no",
      "p.lease_job_id",
      "p.session_checked_at",
      "p.session_ok",
      // The counter belongs to `pages_day`: an older day means nothing counted yet today.
      sql<number>`CASE WHEN p.pages_day = current_date THEN p.pages_today ELSE 0 END`.as("pages_today"),
      "p.cooldown_until",
      "p.consecutive_captchas",
      "p.last_used_at",
      "p.last_error",
      "p.created_at",
      (eb) =>
        eb
          .selectFrom("human_task as t")
          .select((e) => e.fn.countAll<string>().as("n"))
          .whereRef("t.browser_profile_id", "=", "p.id")
          .where("t.status", "in", ["open", "claimed"])
          .as("open_tasks"),
    ]);
}

type ProfileRow = Awaited<ReturnType<ReturnType<typeof profilesQuery>["execute"]>>[number];

const DEFAULT_LIMITS: ProfileLimitsRecord = { pages_per_hour: 120, delay_s: [8, 25], max_shops_per_query: 20, active_hours: null };

function toProfile(r: ProfileRow): ProfileRecord {
  return {
    id: Number(r.id),
    site: r.site,
    label: r.label,
    accountLabel: r.account_label,
    hostId: r.host_id,
    engine: r.engine,
    proxyId: r.proxy_id === null ? null : Number(r.proxy_id),
    proxyLabel: r.proxy_label,
    locale: r.locale,
    timezone: r.timezone,
    windowSize: r.window_size,
    limits: { ...DEFAULT_LIMITS, ...(r.limits as Partial<ProfileLimitsRecord>) },
    status: r.status as ProfileStatus,
    running: r.running,
    displayNo: r.display_no,
    leaseJobId: r.lease_job_id === null ? null : Number(r.lease_job_id),
    sessionCheckedAt: r.session_checked_at,
    sessionOk: r.session_ok,
    pagesToday: Number(r.pages_today),
    openTaskCount: Number(r.open_tasks ?? 0),
    cooldownUntil: r.cooldown_until,
    consecutiveCaptchas: r.consecutive_captchas,
    lastUsedAt: r.last_used_at,
    lastError: r.last_error,
    createdAt: r.created_at,
  };
}

export async function listProfiles(db: Executor, filters: { site?: string; status?: string; hostId?: string } = {}): Promise<ProfileRecord[]> {
  let query = profilesQuery(db);
  if (filters.site) query = query.where("p.site", "=", filters.site);
  if (filters.status) query = query.where("p.status", "=", filters.status);
  if (filters.hostId) query = query.where("p.host_id", "=", filters.hostId);
  return (await query.orderBy("p.id").execute()).map(toProfile);
}

export async function getProfile(db: Executor, id: number): Promise<ProfileRecord | null> {
  const row = await profilesQuery(db).where("p.id", "=", String(id)).executeTakeFirst();
  return row ? toProfile(row) : null;
}

export async function sessionHistory(db: Executor, profileId: number, limit = 20): Promise<{ checkedAt: Date; ok: boolean; note: string | null }[]> {
  const rows = await db
    .selectFrom("profile_session_check")
    .select(["checked_at", "ok", "note"])
    .where("profile_id", "=", String(profileId))
    .orderBy("checked_at", "desc")
    .limit(limit)
    .execute();
  return rows.map((r) => ({ checkedAt: r.checked_at, ok: r.ok, note: r.note }));
}

/** New profile in `draft`, with the smallest free display number on its host. */
export async function createProfile(
  db: Executor,
  input: { site: string; label: string; accountLabel: string; hostId: string; locale: string; timezone: string; limits: ProfileLimitsRecord },
): Promise<number> {
  // The host row lock serialises display allocation per host.
  await db.selectFrom("browser_host").select("id").where("id", "=", input.hostId).forUpdate().executeTakeFirstOrThrow();
  const used = await db.selectFrom("browser_profile").select("display_no").where("host_id", "=", input.hostId).execute();
  const taken = new Set(used.map((r) => r.display_no));
  let displayNo = 1;
  while (taken.has(displayNo)) displayNo++;
  const row = await db
    .insertInto("browser_profile")
    .values({
      site: input.site,
      label: input.label,
      account_label: input.accountLabel,
      host_id: input.hostId,
      locale: input.locale,
      timezone: input.timezone,
      limits: JSON.stringify(input.limits),
      display_no: displayNo,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return Number(row.id);
}

export async function updateProfileSettings(db: Executor, id: number, patch: { label?: string; limits?: ProfileLimitsRecord; hostId?: string }): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  await db
    .updateTable("browser_profile")
    .set({
      ...(patch.label !== undefined && { label: patch.label }),
      ...(patch.limits !== undefined && { limits: JSON.stringify(patch.limits) }),
      ...(patch.hostId !== undefined && { host_id: patch.hostId }),
    })
    .where("id", "=", String(id))
    .execute();
}

async function emitStatus(db: Executor, profileId: number, status: ProfileStatus, extra: Record<string, unknown> = {}): Promise<void> {
  await appendRunEvent(db, null, { type: "profile.status_changed", profile_id: profileId, status, ...extra });
}

/**
 * Moves a profile to `to` when it is currently in one of `from` (or any state when omitted). A busy
 * profile keeps its lease bookkeeping consistent: leaving `busy` clears the lease. Returns false
 * when the transition did not apply.
 */
export async function setProfileStatus(
  db: Executor,
  id: number,
  to: ProfileStatus,
  options: { from?: readonly ProfileStatus[]; lastError?: string | null } = {},
): Promise<boolean> {
  let query = db
    .updateTable("browser_profile")
    .set({
      status: to,
      ...(to !== "busy" && { lease_job_id: null, lease_expires_at: null }),
      ...(options.lastError !== undefined && { last_error: options.lastError }),
    })
    .where("id", "=", String(id))
    .where("status", "!=", to);
  if (options.from) query = query.where("status", "in", [...options.from]);
  const result = await query.executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return false;
  await emitStatus(db, id, to);
  return true;
}

export async function setProfileRunning(db: Executor, id: number, running: boolean, lastError?: string | null): Promise<void> {
  await db
    .updateTable("browser_profile")
    .set({ running, ...(lastError !== undefined && { last_error: lastError }) })
    .where("id", "=", String(id))
    .execute();
}

/**
 * Stores a session check. Logged in → `ready` (from draft/needs_login/error); logged out →
 * `needs_login` (unless the profile is disabled). Returns the profile's new status.
 */
export async function recordSessionCheck(db: Executor, id: number, ok: boolean, note: string | null): Promise<ProfileStatus | null> {
  await db.insertInto("profile_session_check").values({ profile_id: id, ok, note }).execute();
  await db
    .updateTable("browser_profile")
    .set({ session_checked_at: sql`now()`, session_ok: ok, ...(ok && { consecutive_captchas: 0, last_error: null }) })
    .where("id", "=", String(id))
    .execute();
  const checkedAt = new Date().toISOString();
  if (ok) await setProfileStatus(db, id, "ready", { from: ["draft", "needs_login", "error"] });
  else await setProfileStatus(db, id, "needs_login", { from: ["draft", "ready", "busy", "error", "cooling_down"] });
  const status = (await db.selectFrom("browser_profile").select("status").where("id", "=", String(id)).executeTakeFirst())?.status as ProfileStatus | undefined;
  if (status) await appendRunEvent(db, null, { type: "profile.session_checked", profile_id: id, status, checked_at: checkedAt });
  return status ?? null;
}

// ─────────────────────────── lease (plan v2 §5.5) ───────────────────────────

export interface ProfileLease {
  readonly id: number;
  readonly hostId: string;
  readonly proxyId: number | null;
  readonly limits: ProfileLimitsRecord;
}

/**
 * Takes one ready profile for a job: online host, out of cooldown, inside active hours, approved
 * proxy if any. The checkpoint's profile wins (keeps pagination on one account), then the least
 * recently used. requiredId pins a checkpoint to its account without fallback.
 * Concurrent callers never get the same profile (SKIP LOCKED).
 */
export async function acquireProfileLease(db: Executor, input: { site: string; jobId: number; preferId?: number | null; requiredId?: number | null; leaseS: number }): Promise<ProfileLease | null> {
  const { rows } = await sql<{ id: string; host_id: string; proxy_id: string | null; limits: Partial<ProfileLimitsRecord> }>`
    WITH pick AS (
      SELECT p.id FROM browser_profile p
      JOIN browser_host h ON h.id = p.host_id AND h.status = 'online'
      WHERE p.site = ${input.site} AND p.status = 'ready'
        AND (${input.requiredId ?? null}::bigint IS NULL OR p.id = ${input.requiredId ?? null}::bigint)
        AND NOT EXISTS (SELECT 1 FROM human_task t WHERE t.browser_profile_id = p.id AND t.status IN ('open', 'claimed'))
        AND (p.cooldown_until IS NULL OR p.cooldown_until < now())
        AND in_active_hours(p.limits, now())
        AND (p.proxy_id IS NULL OR EXISTS (SELECT 1 FROM proxy x WHERE x.id = p.proxy_id AND x.enabled))
      ORDER BY (p.id = ${input.preferId ?? null}::bigint) DESC NULLS LAST, p.last_used_at NULLS FIRST, p.id
      LIMIT 1
      FOR UPDATE OF p SKIP LOCKED)
    UPDATE browser_profile b
    SET status = 'busy', lease_job_id = ${input.jobId}, lease_expires_at = now() + make_interval(secs => ${input.leaseS}), last_used_at = now()
    FROM pick WHERE b.id = pick.id
    RETURNING b.id, b.host_id, b.proxy_id, b.limits`.execute(db);
  const row = rows[0];
  if (!row) return null;
  const id = Number(row.id);
  await appendRunEvent(db, null, { type: "profile.lease_changed", profile_id: id, status: "busy" });
  return { id, hostId: row.host_id, proxyId: row.proxy_id === null ? null : Number(row.proxy_id), limits: { ...DEFAULT_LIMITS, ...row.limits } };
}

export type LeaseOutcome = "ok" | "login_required" | "captcha" | "url_skipped";

/**
 * Gives the profile back. `captcha` counts towards a cooldown; `login_required` sends the profile
 * to `needs_login` (the caller opens the human task). `url_skipped` keeps the profile ready
 * for a different URL without retrying or solving the failed page. Only the lease holder can release.
 */
export async function releaseProfileLease(
  db: Executor,
  input: { profileId: number; jobId: number; outcome: LeaseOutcome; pages?: number; captchasBeforeCooldown: number; cooldownS: number },
): Promise<ProfileStatus | null> {
  const row = await db
    .selectFrom("browser_profile")
    .select(["status", "lease_job_id", "consecutive_captchas", sql<number>`CASE WHEN pages_day = current_date THEN pages_today ELSE 0 END`.as("pages_today")])
    .where("id", "=", String(input.profileId))
    .forUpdate()
    .executeTakeFirst();
  if (!row || row.status !== "busy" || Number(row.lease_job_id) !== input.jobId) return null;
  const captchas = input.outcome === "captcha" ? row.consecutive_captchas + 1 : input.outcome === "ok" ? 0 : row.consecutive_captchas;
  const cooling = input.outcome === "captcha" && captchas >= input.captchasBeforeCooldown;
  const next: ProfileStatus = cooling ? "cooling_down" : input.outcome !== "ok" && input.outcome !== "url_skipped" ? "needs_login" : "ready";
  await db
    .updateTable("browser_profile")
    .set({
      status: next,
      lease_job_id: null,
      lease_expires_at: null,
      consecutive_captchas: cooling ? 0 : captchas,
      ...(cooling && { cooldown_until: sql`now() + make_interval(secs => ${input.cooldownS})` }),
      pages_today: Number(row.pages_today) + (input.pages ?? 0),
      pages_day: sql`current_date`,
    })
    .where("id", "=", String(input.profileId))
    .execute();
  await emitStatus(db, input.profileId, next);
  return next;
}

/** Leases whose job died: the profile goes back to `ready`. Returns the ids freed. */
export async function expireProfileLeases(db: Executor): Promise<number[]> {
  const rows = await db
    .updateTable("browser_profile")
    .set({ status: "ready", lease_job_id: null, lease_expires_at: null })
    .where("status", "=", "busy")
    .where("lease_expires_at", "<", sql<Date>`now()`)
    .returning("id")
    .execute();
  for (const row of rows) await emitStatus(db, Number(row.id), "ready");
  return rows.map((r) => Number(r.id));
}

/** Cooled-down profiles are usable again. */
export async function endCooldowns(db: Executor): Promise<number[]> {
  const rows = await db
    .updateTable("browser_profile")
    .set({ status: "ready", cooldown_until: null })
    .where("status", "=", "cooling_down")
    .where("cooldown_until", "<", sql<Date>`now()`)
    .returning("id")
    .execute();
  for (const row of rows) await emitStatus(db, Number(row.id), "ready");
  return rows.map((r) => Number(r.id));
}

/** Ready/busy profiles whose last session check is older than `minutes` (periodic re-check). */
export async function profilesDueForCheck(db: Executor, minutes: number): Promise<ProfileRecord[]> {
  const rows = await profilesQuery(db)
    .where("p.status", "=", "ready")
    .where("p.running", "=", true)
    .where((eb) => eb.or([eb("p.session_checked_at", "is", null), eb("p.session_checked_at", "<", sql<Date>`now() - make_interval(mins => ${minutes})`)]))
    .execute();
  return rows.map(toProfile);
}
