import type { BrowserHostOut, BrowserProfileDetail, HumanTaskItem } from "@/api/types";

import { RUNS } from "./fixtures";

const minutesFromNow = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const DEFAULT_LIMITS: BrowserProfileDetail["limits"] = { pages_per_hour: 120, delay_s: [8, 25], max_shops_per_query: 20, active_hours: null };

export function initialHosts(): BrowserHostOut[] {
  return [
    { id: "bh-01", status: "online", capacity: 4, running: 2, version: "0.3.1", last_seen_at: minutesFromNow(-0.2) },
    { id: "bh-02", status: "degraded", capacity: 2, running: 0, version: "0.3.0", last_seen_at: minutesFromNow(-4) },
  ];
}

function profile(base: Partial<BrowserProfileDetail> & Pick<BrowserProfileDetail, "id" | "label" | "account_label" | "status">): BrowserProfileDetail {
  return {
    site: "alibaba1688", host_id: "bh-01", engine: "chromium", proxy_id: null, proxy_label: null, running: false,
    session_checked_at: null, session_ok: null, pages_today: 0, pages_limit: 1200, open_task_count: 0,
    cooldown_until: null, last_used_at: null, last_error: null, locale: "zh-CN", timezone: "Asia/Shanghai",
    window_size: "1280x800", limits: DEFAULT_LIMITS, created_at: "2026-10-01T03:00:00Z", session_history: [],
    ...base,
  };
}

export function initialProfiles(): BrowserProfileDetail[] {
  return [
    profile({
      id: 1, label: "1688 · tài khoản chính", account_label: "KH-chinh (138****0921)", status: "needs_login",
      session_ok: false, session_checked_at: minutesFromNow(-12), pages_today: 214, open_task_count: 1,
      last_error: "Phiên 1688 hết hạn, cần đăng nhập lại.", last_used_at: minutesFromNow(-15),
      session_history: [
        { checked_at: minutesFromNow(-12), ok: false, note: "Bị chuyển về trang login.1688.com" },
        { checked_at: minutesFromNow(-180), ok: true, note: null },
      ],
    }),
    profile({
      id: 2, label: "1688 · tài khoản phụ A", account_label: "KH-phuA", status: "busy", session_ok: true, running: true,
      session_checked_at: minutesFromNow(-30), pages_today: 1104, last_used_at: minutesFromNow(-0.5),
      limits: { ...DEFAULT_LIMITS, pages_per_hour: 90, active_hours: { start: "08:00", end: "22:00", tz: "Asia/Shanghai" } },
      session_history: [{ checked_at: minutesFromNow(-30), ok: true, note: null }],
    }),
    profile({
      id: 3, label: "1688 · tài khoản phụ B", account_label: "KH-phuB", status: "cooling_down", host_id: "bh-02", running: true,
      session_ok: true, session_checked_at: minutesFromNow(-90), pages_today: 640, cooldown_until: minutesFromNow(20),
      open_task_count: 1,
    }),
  ];
}

export function initialHumanTasks(): HumanTaskItem[] {
  const run = RUNS[0]!;
  return [
    {
      id: 7, kind: "login_1688", status: "open", run_id: run.id, run_label: run.label, browser_profile_id: 1,
      browser_profile_label: "1688 · tài khoản chính", supplier_id: null, supplier_name: null, reason: "LOGIN_REQUIRED",
      expires_at: minutesFromNow(25), claimed_by: null, claimed_by_user_id: null, claimed_at: null, created_at: minutesFromNow(-12),
    },
    {
      id: 8, kind: "captcha", status: "claimed", run_id: run.id, run_label: run.label, browser_profile_id: 3,
      browser_profile_label: "1688 · tài khoản phụ B", supplier_id: null, supplier_name: null, reason: "CAPTCHA",
      expires_at: minutesFromNow(9), claimed_by: "admin@example.com", claimed_by_user_id: 1, claimed_at: minutesFromNow(-3), created_at: minutesFromNow(-6),
    },
    {
      id: 9, kind: "registry_lookup", status: "open", run_id: run.id, run_label: run.label, browser_profile_id: null,
      browser_profile_label: null, supplier_id: 501, supplier_name: "广州美丽源化妆品有限公司", reason: null,
      expires_at: null, claimed_by: null, claimed_by_user_id: null, claimed_at: null, created_at: minutesFromNow(-60),
    },
    {
      id: 6, kind: "login_1688", status: "done", run_id: 11, run_label: RUNS[1]!.label, browser_profile_id: 2,
      browser_profile_label: "1688 · tài khoản phụ A", supplier_id: null, supplier_name: null, reason: "LOGIN_REQUIRED",
      expires_at: "2026-10-03T09:00:00Z", claimed_by: "operator@example.com", claimed_by_user_id: 2, claimed_at: "2026-10-03T08:40:00Z", created_at: "2026-10-03T08:35:00Z",
    },
  ];
}

/** Codes POST /resolve answers before succeeding, per task (demoes the keep-open hints). */
export function initialResolveQueues(): Map<number, string[]> {
  return new Map([[7, ["STILL_ON_LOGIN_PAGE"]], [8, ["CAPTCHA_DETECTED"]]]);
}

export const COOKIE_DOMAINS = [
  { domain: ".1688.com", count: 23, http_only: 9, session: 6 },
  { domain: ".taobao.com", count: 11, http_only: 4, session: 2 },
  { domain: ".alibaba.com", count: 5, http_only: 2, session: 1 },
];
