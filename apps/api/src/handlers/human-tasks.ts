/**
 * Human tasks (SAD 08 §8.3 "Người thao tác", plan v2 Bước 9): the inbox, claim with a one-use VNC
 * token for the profile's screen, release, and resolve after a real session check — the system
 * never solves a login or CAPTCHA itself (contract 9.4).
 */
import type { HumanTaskItem, VncClaim } from "@sourcinghub/contracts";
import { getRun, addJob, getQueryLog, claimTask, getProfile, getTask, listHumanTasks, releaseTask, resolveTask, type TaskRecord } from "@sourcinghub/db";
import { checkProfileSession, openLoginSession, startProfile } from "@sourcinghub/infra";
import type { z } from "zod";

import { currentUser, hasRole } from "../auth/authorize.ts";
import { opaqueToken, sha256Hex } from "../auth/tokens.ts";
import type { AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { closeScreens } from "../vnc.ts";
import { profileDeps, siteConfig, viaHost } from "./browser.ts";
import { iso, isoOrNull, notFound } from "./format.ts";
import { activeKeywords, runLabel } from "./runs.ts";

/** A VNC token opens one WebSocket handshake within this time. */
export const VNC_TOKEN_TTL_MS = 15 * 60_000;

type Item = z.infer<typeof HumanTaskItem>;

async function items(ctx: AppContext, filters: Parameters<typeof listHumanTasks>[1]): Promise<Item[]> {
  const keywords = await activeKeywords(ctx.db);
  return (await listHumanTasks(ctx.db, filters)).map((t) => ({
    id: Number(t.id),
    kind: t.kind as Item["kind"],
    status: t.status as Item["status"],
    run_id: t.run_id === null ? null : Number(t.run_id),
    run_label: t.run_id === null || !t.brand_keys ? null : runLabel({ id: Number(t.run_id), brandKeys: t.brand_keys, cityKey: t.city_key ?? "" }, keywords),
    browser_profile_id: t.browser_profile_id === null ? null : Number(t.browser_profile_id),
    browser_profile_label: t.profile_label,
    supplier_id: t.supplier_id === null ? null : Number(t.supplier_id),
    supplier_name: null,
    reason: t.reason,
    expires_at: isoOrNull(t.expires_at),
    claimed_by: t.claimed_by,
    claimed_by_user_id: t.claimed_by_id === null ? null : Number(t.claimed_by_id),
    claimed_at: isoOrNull(t.claimed_at),
    created_at: iso(t.created_at),
  }));
}

async function itemOf(ctx: AppContext, id: number): Promise<Item> {
  return (await items(ctx, { id }))[0] ?? notFound(`việc #${id}`);
}

function browserTask(task: TaskRecord | null, id: number): TaskRecord & { profileId: number } {
  if (!task) notFound(`việc #${id}`);
  if (task.kind === "registry_lookup" || task.profileId === null) {
    throw new ApiError(501, "Việc tra cứu đăng ký kinh doanh sẽ có ở giai đoạn nhập tay (Bước 10).", "NOT_IMPLEMENTED_YET");
  }
  return task as TaskRecord & { profileId: number };
}

/** Claims (or re-claims) a browser task and returns how to reach the profile's screen. */
export async function claimBrowserTask(ctx: AppContext, taskId: number, userId: number): Promise<z.infer<typeof VncClaim>> {
  const task = browserTask(await getTask(ctx.db, taskId), taskId);
  const profile = (await getProfile(ctx.db, task.profileId)) ?? notFound(`profile #${task.profileId}`);
  const token = opaqueToken();
  const tokenExpiresAt = new Date(Date.now() + VNC_TOKEN_TTL_MS);
  const result = await ctx.db.transaction().execute((tx) => claimTask(tx, { taskId, userId, tokenHash: sha256Hex(token), tokenExpiresAt }));
  if (result.kind === "taken") {
    throw new ApiError(409, `Việc này đang do ${result.byEmail ?? "người khác"} xử lý.`, "ALREADY_CLAIMED", { claimed_by_name: result.byEmail });
  }
  if (result.kind === "closed") throw new ApiError(409, "Việc này đã đóng.", "TASK_CLOSED");
  // The person needs a browser to look at (idempotent; also recovers one lost to a host restart).
  // If it cannot start, the task goes back to the inbox instead of staying locked to this person.
  try {
    await viaHost(async () => startProfile(profileDeps(ctx), profile.id, (await siteConfig(ctx)).login_url));
  } catch (error) {
    await releaseTask(ctx.db, taskId, userId);
    throw error;
  }
  return {
    kind: "vnc",
    task_id: taskId,
    vnc_url: `/vnc/${profile.hostId}/${profile.id}`,
    vnc_token: token,
    browser_profile_id: profile.id,
    token_expires_at: tokenExpiresAt.toISOString(),
    task_expires_at: isoOrNull(result.task.expiresAt),
  };
}

export function humanTaskHandlers(ctx: AppContext): Handlers {
  return {
    list_human_tasks: async (request) => {
      const q = request.query as { status?: string; kind?: string; run_id?: number; browser_profile_id?: number };
      return items(ctx, {
        createdBy: currentUser(request).id,
        includeGlobal: currentUser(request).role === "admin",
        ...(q.status && { status: q.status }),
        ...(q.kind && { kind: q.kind }),
        ...(q.run_id !== undefined && { runId: q.run_id }),
        ...(q.browser_profile_id !== undefined && { profileId: q.browser_profile_id }),
      });
    },

    /** "Đăng nhập" on a profile: its open task (created if needed), claimed for the caller. */
    open_profile_login_session: async (request) => {
      const { profile_id: id } = request.params as { profile_id: number };
      if (!(await getProfile(ctx.db, id))) notFound(`profile #${id}`);
      const task = await viaHost(async () => openLoginSession(profileDeps(ctx), id, await siteConfig(ctx)));
      if (task.runId !== null) throw new ApiError(409, "Profile đang có việc thuộc một lần chạy.", "PROFILE_BUSY");
      return claimBrowserTask(ctx, task.id, currentUser(request).id);
    },

    get_human_task: async (request) => itemOf(ctx, (request.params as { task_id: number }).task_id),

    claim_human_task: async (request) => claimBrowserTask(ctx, (request.params as { task_id: number }).task_id, currentUser(request).id),

    release_human_task: async (request) => {
      const { task_id: id } = request.params as { task_id: number };
      const user = currentUser(request);
      // Admins may free a task someone left claimed; others only their own.
      const released = await releaseTask(ctx.db, id, user.id, hasRole(user, "admin"));
      if (!released) throw new ApiError(409, "Chỉ người đang nhận việc (hoặc admin) mới trả lại được.", "NOT_CLAIMED_BY_YOU");
      if (released.profileId !== null) closeScreens(released.profileId);
      return itemOf(ctx, id);
    },

    resolve_human_task: async (request) => {
      const { task_id: id } = request.params as { task_id: number };
      const user = currentUser(request);
      const task = browserTask(await getTask(ctx.db, id), id);
      if (task.status !== "open" && task.status !== "claimed") throw new ApiError(409, "Việc này đã đóng.", "TASK_CLOSED");
      if (task.status === "claimed" && task.claimedBy !== user.id && !hasRole(user, "admin")) {
        throw new ApiError(409, `Việc này đang do ${task.claimedByEmail ?? "người khác"} xử lý.`, "ALREADY_CLAIMED", { claimed_by_name: task.claimedByEmail });
      }
      // The person's word is not enough: the session must really work now.
      const outcome = await viaHost(async () => checkProfileSession(profileDeps(ctx), task.profileId, await siteConfig(ctx), { showLoginPage: false }));
      if (!outcome.loggedIn) {
        const [code, detail] = outcome.captcha
          ? (["CAPTCHA_DETECTED", "Trang vẫn đang yêu cầu xác minh (CAPTCHA). Hoàn tất xác minh trong cửa sổ rồi bấm Đã xong."] as const)
          : (["STILL_ON_LOGIN_PAGE", "Chưa đăng nhập được: trang vẫn chuyển về đăng nhập. Đăng nhập xong trong cửa sổ rồi bấm Đã xong."] as const);
        throw new ApiError(409, detail, code, { action: "keep_open" });
      }
      await ctx.db.transaction().execute(async (tx) => {
        if (!(await resolveTask(tx, id, user.id, hasRole(user, "admin")))) {
          throw new ApiError(409, "Chỉ người đang nhận việc (hoặc admin) mới đánh dấu xong được.", "NOT_CLAIMED_BY_YOU");
        }
        for (const queryId of task.queryLogIds) {
          const ql = await getQueryLog(tx, queryId);
          if (!ql || ql.status !== "waiting_human" || (await getRun(tx, ql.runId))?.status === "cancelled") continue;
          await tx.updateTable("query_log").set({ status: "pending", reason_code: null, reason_detail: null }).where("id", "=", String(queryId)).where("status", "=", "waiting_human").execute();
          await addJob(tx, ql.source.startsWith("apify_") ? "discover_apify" : ql.source === "alibaba1688" ? "discover_1688" : "discover", { queryLogId: queryId }, { jobKey: `resume:${queryId}`, maxAttempts: 5 });
        }
      });
      closeScreens(task.profileId);
      return itemOf(ctx, id);
    },
  };
}
