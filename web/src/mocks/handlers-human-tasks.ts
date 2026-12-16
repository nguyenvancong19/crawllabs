import { http, HttpResponse } from "msw";

import type { HumanTaskItem, UserOut, VncClaim } from "@/api/types";

import { db, userOf } from "./db";
import { problem, problemWith } from "./problem";

const API = "/api/v1";
const TOKEN_TTL_MS = 15 * 60_000;
const LOGIN_TASK_TTL_MS = 30 * 60_000;

const KEEP_OPEN_DETAIL: Record<string, string> = {
  STILL_ON_LOGIN_PAGE: "Trình duyệt vẫn ở trang đăng nhập 1688.",
  CAPTCHA_DETECTED: "Trang 1688 vẫn hiện xác minh.",
  SESSION_NOT_CONFIRMED: "Chưa xác nhận được phiên đăng nhập.",
};

export function requireOperator(request: Request): UserOut | Response {
  const user = userOf(request);
  if (!user) return problem(401, "Chưa đăng nhập.");
  return user.role === "viewer" ? problem(403, "Bạn không có quyền thực hiện thao tác này.") : user;
}

function replaceTask(next: HumanTaskItem): HumanTaskItem {
  db.humanTasks = db.humanTasks.map((t) => (t.id === next.id ? next : t));
  return next;
}

function randomToken(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A fresh single-use VNC token for the task's profile. */
function vncClaimFor(task: HumanTaskItem): VncClaim {
  const profile = db.profiles.find((p) => p.id === task.browser_profile_id);
  return {
    kind: "vnc",
    task_id: task.id,
    vnc_url: `/vnc/${profile?.host_id ?? "bh-01"}/${task.browser_profile_id ?? 0}`,
    vnc_token: randomToken(),
    browser_profile_id: task.browser_profile_id ?? 0,
    token_expires_at: new Date(Date.now() + TOKEN_TTL_MS).toISOString(),
    task_expires_at: task.expires_at,
  };
}

/** Like the API, claiming a remote-browser task starts the profile's browser if it is not running. */
function autoStartProfile(profileId: number | null): void {
  db.profiles = db.profiles.map((p) => (p.id === profileId && !p.running
    ? { ...p, running: true, status: p.status === "draft" ? "needs_login" : p.status }
    : p));
}

/** Claim for `user` (re-claim by the same user returns a fresh token). */
export function claimFor(task: HumanTaskItem, user: UserOut): Response {
  if (task.status !== "open" && task.status !== "claimed") return problemWith(409, "TASK_CLOSED", "Việc đã đóng.");
  if (task.status === "claimed" && task.claimed_by_user_id !== user.id) {
    return problemWith(409, "ALREADY_CLAIMED", "Việc đã có người nhận.", { claimed_by_name: task.claimed_by });
  }
  if (task.kind === "registry_lookup") return problem(501, "Tra cứu đăng ký kinh doanh sẽ có ở giai đoạn sau.");
  autoStartProfile(task.browser_profile_id);
  const claimed = replaceTask({
    ...task, status: "claimed", claimed_by: user.email, claimed_by_user_id: user.id, claimed_at: task.claimed_at ?? new Date().toISOString(),
  });
  return HttpResponse.json(vncClaimFor(claimed));
}

/** login-session: reuse the profile's open/claimed login task or open one. */
export function loginTaskFor(profileId: number, label: string): HumanTaskItem {
  const existing = db.humanTasks.find((t) => t.browser_profile_id === profileId && t.kind === "login_1688" && (t.status === "open" || t.status === "claimed"));
  if (existing) return existing;
  const created: HumanTaskItem = {
    id: Math.max(0, ...db.humanTasks.map((t) => t.id)) + 1, kind: "login_1688", status: "open", run_id: null, run_label: null,
    browser_profile_id: profileId, browser_profile_label: label, supplier_id: null, supplier_name: null, reason: "LOGIN_REQUIRED",
    expires_at: new Date(Date.now() + LOGIN_TASK_TTL_MS).toISOString(), claimed_by: null, claimed_by_user_id: null, claimed_at: null, created_at: new Date().toISOString(),
  };
  db.humanTasks = [created, ...db.humanTasks];
  return created;
}

function withOwnTask(request: Request, id: string | readonly string[] | undefined, fn: (task: HumanTaskItem) => Response): Response {
  const user = requireOperator(request);
  if (user instanceof Response) return user;
  const task = db.humanTasks.find((t) => t.id === Number(id));
  if (!task) return problem(404, "Không tìm thấy việc.");
  if (task.status !== "claimed" || task.claimed_by_user_id !== user.id) return problemWith(409, "NOT_CLAIMED_BY_YOU", "Bạn chưa nhận việc này.");
  return fn(task);
}

export const humanTaskHandlers = [
  http.get(`${API}/human-tasks`, ({ request }) => {
    const user = requireOperator(request);
    if (user instanceof Response) return user;
    const p = new URL(request.url).searchParams;
    const profileId = p.get("browser_profile_id");
    return HttpResponse.json(db.humanTasks.filter((t) =>
      (!p.get("status") || t.status === p.get("status")) && (!p.get("kind") || t.kind === p.get("kind"))
      && (!p.get("run_id") || t.run_id === Number(p.get("run_id"))) && (!profileId || t.browser_profile_id === Number(profileId))));
  }),
  http.get(`${API}/human-tasks/:id`, ({ params, request }) => {
    const user = requireOperator(request);
    if (user instanceof Response) return user;
    const task = db.humanTasks.find((t) => t.id === Number(params.id));
    return task ? HttpResponse.json(task) : problem(404, "Không tìm thấy việc.");
  }),
  http.post(`${API}/human-tasks/:id/claim`, ({ params, request }) => {
    const user = requireOperator(request);
    if (user instanceof Response) return user;
    const task = db.humanTasks.find((t) => t.id === Number(params.id));
    return task ? claimFor(task, user) : problem(404, "Không tìm thấy việc.");
  }),
  http.post(`${API}/human-tasks/:id/release`, ({ params, request }) => withOwnTask(request, params.id, (task) =>
    HttpResponse.json(replaceTask({ ...task, status: "open", claimed_by: null, claimed_by_user_id: null, claimed_at: null })))),
  http.post(`${API}/human-tasks/:id/resolve`, ({ params, request }) => withOwnTask(request, params.id, (task) => {
    const queue = db.resolveQueues.get(task.id) ?? [];
    const [code, ...rest] = queue;
    if (code) {
      db.resolveQueues.set(task.id, rest);
      return problemWith(409, code, KEEP_OPEN_DETAIL[code] ?? "Chưa xong.", { action: "keep_open" });
    }
    db.profiles = db.profiles.map((p) => (p.id === task.browser_profile_id
      ? { ...p, status: "ready", session_ok: true, session_checked_at: new Date().toISOString(), last_error: null, open_task_count: Math.max(0, p.open_task_count - 1) }
      : p));
    return HttpResponse.json(replaceTask({ ...task, status: "done" }));
  })),
];
