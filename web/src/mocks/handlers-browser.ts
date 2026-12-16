import { http, HttpResponse } from "msw";

import type { BrowserProfileCreate, BrowserProfileDetail, BrowserProfilePatch, ConcurrencySlot, ProfileStatus } from "@/api/types";

import { db, roleOf, userOf } from "./db";
import { COOKIE_DOMAINS } from "./fixtures-browser";
import { claimFor, loginTaskFor, requireOperator } from "./handlers-human-tasks";
import { problem } from "./problem";

const API = "/api/v1";
const ADMIN_ACTIONS = new Set(["start", "stop", "enable", "disable", "backup"]);

const forbidden = () => problem(403, "Bạn không có quyền thực hiện thao tác này.");
const isAdmin = (request: Request) => roleOf(request) === "admin";
const DETAIL_ONLY = new Set(["limits", "locale", "timezone", "window_size", "created_at", "session_history"]);
const listItem = (profile: BrowserProfileDetail) =>
  Object.fromEntries(Object.entries(profile).filter(([key]) => !DETAIL_ONLY.has(key)));

function withProfile(id: string | readonly string[] | undefined, fn: (profile: BrowserProfileDetail) => Response): Response {
  const profile = db.profiles.find((p) => p.id === Number(id));
  return profile ? fn(profile) : problem(404, "Không tìm thấy profile.");
}

function replaceProfile(next: BrowserProfileDetail): BrowserProfileDetail {
  db.profiles = db.profiles.map((p) => (p.id === next.id ? next : p));
  return next;
}

const SLOT_OF: Record<ProfileStatus, ConcurrencySlot["slot_state"]> = {
  draft: "idle", needs_login: "login_needed", ready: "idle", busy: "crawling", cooling_down: "cooling_down", disabled: "disabled", error: "error",
};

function concurrency(): ConcurrencySlot[] {
  const run = db.runs.find((r) => r.id === 12);
  return db.profiles.filter((p) => p.status !== "draft").map((p) => {
    const crawling = p.status === "busy";
    return {
      profile_id: p.id, profile_label: p.label, account_label: p.account_label, host_id: p.host_id, slot_state: SLOT_OF[p.status],
      run_id: crawling ? run?.id ?? null : null, run_label: crawling ? run?.label ?? null : null, query_log_id: crawling ? 5 : null,
      query_text: crawling ? "雅诗兰黛 批发 广州" : null, started_at: crawling ? p.last_used_at : null,
      pages_today: p.pages_today, pages_limit: p.pages_limit,
    };
  });
}

function runAction(profile: BrowserProfileDetail, action: string): BrowserProfileDetail {
  const now = new Date().toISOString();
  switch (action) {
    case "check-session": {
      const ok = profile.status === "ready" || profile.status === "busy";
      return { ...profile, session_ok: ok, session_checked_at: now, session_history: [{ checked_at: now, ok, note: ok ? null : "Chưa đăng nhập" }, ...profile.session_history] };
    }
    case "start": return { ...profile, running: true, status: profile.session_ok ? "ready" : "needs_login" };
    case "stop": return { ...profile, running: false, status: profile.status === "busy" ? "ready" : profile.status };
    case "enable": return { ...profile, status: "needs_login" };
    case "disable": return { ...profile, running: false, status: "disabled" };
    default: return profile;
  }
}

function createProfile(body: BrowserProfileCreate): BrowserProfileDetail {
  const limits = body.limits ?? { pages_per_hour: 120, delay_s: [8, 25], max_shops_per_query: 20, active_hours: null };
  return {
    id: Math.max(0, ...db.profiles.map((p) => p.id)) + 1, site: body.site, label: body.label, account_label: body.account_label,
    host_id: body.host_id, engine: "chromium", proxy_id: null, proxy_label: null, running: false, status: "draft", session_checked_at: null,
    session_ok: null, pages_today: 0, pages_limit: limits.pages_per_hour * 10, open_task_count: 0, cooldown_until: null,
    last_used_at: null, last_error: null, locale: body.locale ?? "zh-CN", timezone: body.timezone ?? "Asia/Shanghai",
    window_size: "1280x800", limits, created_at: new Date().toISOString(), session_history: [],
  };
}

export const browserHandlers = [
  http.get(`${API}/browser-profiles`, ({ request }) => {
    const user = requireOperator(request);
    if (user instanceof Response) return user;
    const p = new URL(request.url).searchParams;
    return HttpResponse.json(db.profiles
      .filter((x) => (!p.get("status") || x.status === p.get("status")) && (!p.get("host_id") || x.host_id === p.get("host_id")))
      .map(listItem));
  }),
  http.post(`${API}/browser-profiles`, async ({ request }) => {
    if (!isAdmin(request)) return forbidden();
    const body = (await request.json()) as BrowserProfileCreate;
    if (!db.hosts.some((h) => h.id === body.host_id)) {
      return problem(422, "Máy chủ trình duyệt không tồn tại.", [{ path: "body.host_id", message: "Máy chủ không tồn tại." }]);
    }
    if (db.profiles.some((x) => x.label === body.label)) {
      return problem(409, "Tên profile đã tồn tại.", [{ path: "body.label", message: "Tên profile đã tồn tại." }]);
    }
    const created = createProfile(body);
    db.profiles = [...db.profiles, created];
    return HttpResponse.json(created, { status: 201 });
  }),
  http.get(`${API}/browser-profiles/concurrency`, ({ request }) => {
    const user = requireOperator(request);
    return user instanceof Response ? user : HttpResponse.json(concurrency());
  }),
  http.get(`${API}/browser-profiles/:id`, ({ params, request }) => {
    const user = requireOperator(request);
    return user instanceof Response ? user : withProfile(params.id, (profile) => HttpResponse.json(profile));
  }),
  http.patch(`${API}/browser-profiles/:id`, async ({ params, request }) => {
    if (!isAdmin(request)) return forbidden();
    const patch = (await request.json()) as BrowserProfilePatch;
    return withProfile(params.id, (profile) => {
      if (patch.host_id && patch.host_id !== profile.host_id) {
        if (profile.running || profile.status === "busy") return problem(409, "Chỉ đổi máy chủ khi trình duyệt của profile đang dừng.");
        if (!db.hosts.some((h) => h.id === patch.host_id)) return problem(422, "Máy chủ không tồn tại.", [{ path: "body.host_id", message: "Máy chủ không tồn tại." }]);
      }
      return HttpResponse.json(replaceProfile({
        ...profile, ...(patch.label ? { label: patch.label } : {}), ...(patch.host_id ? { host_id: patch.host_id } : {}),
        ...(patch.limits ? { limits: patch.limits, pages_limit: patch.limits.pages_per_hour * 10 } : {}),
      }));
    });
  }),
  http.get(`${API}/browser-profiles/:id/cookies/summary`, ({ params, request }) => {
    if (!isAdmin(request)) return forbidden();
    return withProfile(params.id, (profile) => {
      const domains = profile.session_ok ? COOKIE_DOMAINS : [];
      return HttpResponse.json({ total: domains.reduce((sum, d) => sum + d.count, 0), domains });
    });
  }),
  http.post(`${API}/browser-profiles/:id/login-session`, ({ params, request }) => {
    const user = requireOperator(request);
    if (user instanceof Response) return user;
    return withProfile(params.id, (profile) => {
      if (profile.status === "disabled") return problem(409, "Profile đang tắt.");
      return claimFor(loginTaskFor(profile.id, profile.label), user);
    });
  }),
  http.post(`${API}/browser-profiles/:id/:action`, ({ params, request }) => {
    const action = String(params.action);
    if (!userOf(request)) return problem(401, "Chưa đăng nhập.");
    if (ADMIN_ACTIONS.has(action) && !isAdmin(request)) return forbidden();
    if (action === "backup") return problem(501, "Sao lưu profile sẽ có ở giai đoạn sau.");
    if (!ADMIN_ACTIONS.has(action) && action !== "check-session") return problem(404, "Thao tác không tồn tại.");
    return withProfile(params.id, (profile) => {
      if (action === "start" && profile.running) return problem(409, "Trình duyệt của profile đang chạy.");
      if (action === "stop" && !profile.running) return problem(409, "Trình duyệt của profile đang dừng.");
      replaceProfile(runAction(profile, action));
      return HttpResponse.json({ accepted: true }, { status: 202 });
    });
  }),
  http.get(`${API}/browser-hosts`, ({ request }) => (isAdmin(request) ? HttpResponse.json(db.hosts) : forbidden())),
  http.patch(`${API}/browser-hosts/:id`, async ({ params, request }) => {
    if (!isAdmin(request)) return forbidden();
    const { capacity } = (await request.json()) as { capacity: number };
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 64) {
      return problem(422, "Sức chứa phải từ 1 đến 64.", [{ path: "body.capacity", message: "Từ 1 đến 64." }]);
    }
    const host = db.hosts.find((h) => h.id === params.id);
    if (!host) return problem(404, "Không tìm thấy máy chủ.");
    const next = { ...host, capacity };
    db.hosts = db.hosts.map((h) => (h.id === next.id ? next : h));
    return HttpResponse.json(next);
  }),
];
