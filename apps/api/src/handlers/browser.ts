/**
 * Browser profiles and hosts (ADR 0011, plan v2 §2.5). Profiles carry no fingerprint settings
 * (ADR 0012); proxies are a later phase (P2) and cannot be assigned yet.
 */
import type { BrowserHostOut, BrowserProfileCreate, BrowserProfileDetail, BrowserProfileListItem, BrowserProfilePatch, ConcurrencySlot } from "@sourcinghub/contracts";
import { sourcesConfigSchema, type Alibaba1688Config } from "@sourcinghub/core";
import {
  createProfile,
  getHost,
  getProfile,
  listHosts,
  listProfiles,
  sessionHistory,
  setHostCapacity,
  setProfileStatus,
  updateProfileSettings,
  type HostRecord,
  type ProfileLimitsRecord,
  type ProfileRecord,
} from "@sourcinghub/db";
import { checkProfileSession, HostError, hostClient, startProfile, stopProfile, type ProfileServiceDeps } from "@sourcinghub/infra";
import type { FastifyRequest } from "fastify";
import type { z } from "zod";

import { requireRole } from "../auth/authorize.ts";
import { activeConfigBody, type AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { iso, isoOrNull, notFound } from "./format.ts";

const ADMIN_ACTIONS = new Set(["start", "stop", "enable", "disable", "backup"]);

export async function siteConfig(ctx: AppContext): Promise<Alibaba1688Config> {
  return sourcesConfigSchema.parse(await activeConfigBody(ctx.db, "sources")).alibaba1688;
}

export function profileDeps(ctx: AppContext): ProfileServiceDeps {
  if (!ctx.secrets) throw new ApiError(503, "Máy chủ chưa đặt SECRETS_KEK nên không đọc được token máy chủ trình duyệt.", "SECRETS_DISABLED");
  return { db: ctx.db, secrets: ctx.secrets };
}

/** Host/agent failures as problem details the UI can show as-is. */
export async function viaHost<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HostError) throw new ApiError(error.status >= 500 ? 502 : error.status, error.message, "BROWSER_HOST");
    throw error;
  }
}

/** Pages a profile may open per day: hourly limit × hours of its active window. */
function dailyLimit(limits: ProfileLimitsRecord): number {
  const window = limits.active_hours;
  if (!window) return limits.pages_per_hour * 24;
  const minutes = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
  const span = (minutes(window.end) - minutes(window.start) + 24 * 60) % (24 * 60) || 24 * 60;
  return Math.round((limits.pages_per_hour * span) / 60);
}

export function profileItem(p: ProfileRecord): z.infer<typeof BrowserProfileListItem> {
  return {
    id: p.id,
    site: p.site,
    label: p.label,
    account_label: p.accountLabel,
    host_id: p.hostId,
    engine: p.engine,
    proxy_id: p.proxyId,
    proxy_label: p.proxyLabel,
    status: p.status,
    running: p.running,
    session_checked_at: isoOrNull(p.sessionCheckedAt),
    session_ok: p.sessionOk,
    pages_today: p.pagesToday,
    pages_limit: dailyLimit(p.limits),
    open_task_count: p.openTaskCount,
    cooldown_until: isoOrNull(p.cooldownUntil),
    last_used_at: isoOrNull(p.lastUsedAt),
    last_error: p.lastError,
  };
}

async function profileDetail(ctx: AppContext, id: number): Promise<z.infer<typeof BrowserProfileDetail>> {
  const p = (await getProfile(ctx.db, id)) ?? notFound(`profile #${id}`);
  return {
    ...profileItem(p),
    locale: p.locale,
    timezone: p.timezone,
    window_size: p.windowSize,
    limits: { ...p.limits, delay_s: [p.limits.delay_s[0], p.limits.delay_s[1]], active_hours: p.limits.active_hours },
    created_at: iso(p.createdAt),
    session_history: (await sessionHistory(ctx.db, id)).map((h) => ({ checked_at: iso(h.checkedAt), ok: h.ok, note: h.note })),
  };
}

export function hostOut(h: HostRecord): z.infer<typeof BrowserHostOut> {
  return { id: h.id, capacity: h.capacity, running: h.running, status: h.status, version: h.version, last_seen_at: isoOrNull(h.lastSeenAt) };
}

const SLOT: Readonly<Record<string, z.infer<typeof ConcurrencySlot>["slot_state"]>> = {
  busy: "crawling",
  ready: "idle",
  needs_login: "login_needed",
  draft: "login_needed",
  cooling_down: "cooling_down",
  disabled: "disabled",
  error: "error",
};

async function runAction(ctx: AppContext, request: FastifyRequest, id: number, action: string): Promise<void> {
  if (ADMIN_ACTIONS.has(action)) requireRole(request, "admin", "Chỉ admin được bật/tắt hoặc khởi động/dừng profile.");
  const profile = (await getProfile(ctx.db, id)) ?? notFound(`profile #${id}`);
  const deps = profileDeps(ctx);
  switch (action) {
    case "start":
      await viaHost(() => startProfile(deps, id));
      return;
    case "stop":
      await viaHost(() => stopProfile(deps, id));
      return;
    case "check-session":
      await viaHost(async () => checkProfileSession(deps, id, await siteConfig(ctx), { startIfStopped: true }));
      return;
    case "enable":
      if (!(await setProfileStatus(ctx.db, id, "needs_login", { from: ["disabled"] }))) throw new ApiError(409, "Profile không ở trạng thái tắt.", "INVALID_STATE");
      return;
    case "disable":
      // Disabled first, and never from `busy` (a job may have leased it meanwhile): one guarded UPDATE.
      if (!(await setProfileStatus(ctx.db, id, "disabled", { from: ["draft", "needs_login", "ready", "cooling_down", "error"] })) && profile.status !== "disabled") {
        throw new ApiError(409, "Profile đang được dùng; đợi lần chạy xong rồi tắt.", "PROFILE_BUSY");
      }
      if (profile.running) await viaHost(() => stopProfile(deps, id));
      return;
    default:
      throw new ApiError(501, "Sao lưu profile sẽ có ở giai đoạn sau (P2).", "NOT_IMPLEMENTED_YET");
  }
}

export function browserHandlers(ctx: AppContext): Handlers {
  return {
    list_browser_profiles: async (request) => {
      const q = request.query as { site?: string; status?: string; host_id?: string };
      const profiles = await listProfiles(ctx.db, { ...(q.site && { site: q.site }), ...(q.status && { status: q.status }), ...(q.host_id && { hostId: q.host_id }) });
      return profiles.map(profileItem);
    },

    create_browser_profile: async (request) => {
      const body = request.body as z.infer<typeof BrowserProfileCreate>;
      if (!(await getHost(ctx.db, body.host_id))) {
        throw new ApiError(422, `Chưa đăng ký máy chủ trình duyệt "${body.host_id}".`, "INVALID_INPUT", { errors: [{ path: "body.host_id", message: "Không tồn tại" }] });
      }
      try {
        const id = await ctx.db.transaction().execute((tx) =>
          createProfile(tx, { site: body.site, label: body.label, accountLabel: body.account_label, hostId: body.host_id, locale: body.locale, timezone: body.timezone, limits: body.limits }),
        );
        return profileDetail(ctx, id);
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new ApiError(409, "Tài khoản này đã có profile.", "DUPLICATE_ACCOUNT");
        throw error;
      }
    },

    get_browser_profile: (request) => profileDetail(ctx, (request.params as { profile_id: number }).profile_id),

    update_browser_profile: async (request) => {
      const { profile_id: id } = request.params as { profile_id: number };
      const body = request.body as z.infer<typeof BrowserProfilePatch>;
      const profile = (await getProfile(ctx.db, id)) ?? notFound(`profile #${id}`);
      if (body.proxy_id !== undefined && body.proxy_id !== null) {
        throw new ApiError(422, "Gán proxy chưa bật: cần Bên A duyệt proxy (HĐ 6.4), làm ở giai đoạn sau.", "PROXY_NOT_ENABLED");
      }
      if (body.host_id && body.host_id !== profile.hostId) {
        if (profile.running || profile.status === "busy") throw new ApiError(409, "Chỉ đổi máy chủ khi profile đang dừng.", "PROFILE_RUNNING");
        if (!(await getHost(ctx.db, body.host_id))) throw new ApiError(422, `Chưa đăng ký máy chủ "${body.host_id}".`, "INVALID_INPUT");
      }
      await updateProfileSettings(ctx.db, id, {
        ...(body.label && { label: body.label }),
        ...(body.limits && { limits: body.limits }),
        ...(body.host_id && { hostId: body.host_id }),
      });
      return profileDetail(ctx, id);
    },

    run_browser_profile_action: async (request) => {
      const { profile_id: id, action } = request.params as { profile_id: number; action: string };
      await runAction(ctx, request, id, action);
      return { accepted: true };
    },

    get_profile_cookie_summary: async (request) => {
      const { profile_id: id } = request.params as { profile_id: number };
      const profile = (await getProfile(ctx.db, id)) ?? notFound(`profile #${id}`);
      if (!profile.running) throw new ApiError(409, "Profile chưa chạy.", "PROFILE_STOPPED");
      const summary = await viaHost(async () => (await hostClient(ctx.db, profileDeps(ctx).secrets, profile.hostId)).cookies(id));
      return { total: summary.total, domains: summary.domains.map((d) => ({ domain: d.domain, count: d.count, http_only: d.httpOnly, session: d.session })) };
    },

    get_browser_concurrency: async (): Promise<z.infer<typeof ConcurrencySlot>[]> =>
      (await listProfiles(ctx.db)).map((p) => ({
        profile_id: p.id,
        profile_label: p.label,
        account_label: p.accountLabel,
        host_id: p.hostId,
        slot_state: SLOT[p.status] ?? "error",
        run_id: null,
        run_label: null,
        query_log_id: null,
        query_text: null,
        started_at: null,
        pages_today: p.pagesToday,
        pages_limit: dailyLimit(p.limits),
      })),

    list_browser_hosts: async () => (await listHosts(ctx.db)).map(hostOut),

    update_browser_host: async (request) => {
      const { host_id: id } = request.params as { host_id: string };
      const { capacity } = request.body as { capacity: number };
      return hostOut((await setHostCapacity(ctx.db, id, capacity)) ?? notFound(`máy chủ ${id}`));
    },
  };
}
