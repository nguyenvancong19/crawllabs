/**
 * Browser profiles, proxies and browser hosts (ADR 0011, 0012).
 *
 * Deliberately has no fingerprint/anti-detect fields: ADR 0012 rejects them under contract clause 9.4.
 */
import { z } from "zod";

import { datetime, HostStatus, input, model, nullableDatetime, ProfileStatus, ProxyStatus } from "./common.ts";

export const ActiveHours = input("ActiveHours", {
  start: z.iso.time(),
  end: z.iso.time(),
  tz: z.string().default("Asia/Shanghai"),
});

export const ProfileLimits = input("ProfileLimits", {
  pages_per_hour: z.int().min(1).max(600).default(120),
  delay_s: z.tuple([z.number(), z.number()]).default([8, 25]),
  max_shops_per_query: z.int().min(1).max(200).default(20),
  active_hours: ActiveHours.nullable().default(null),
});

export const BrowserProfileCreate = input("BrowserProfileCreate", {
  site: z.literal("alibaba1688"),
  label: z.string().min(1).max(100),
  account_label: z.string().min(1).max(100).describe("Nhãn hiển thị, không phải mật khẩu"),
  host_id: z.string(),
  locale: z.string().default("zh-CN"),
  timezone: z.string().default("Asia/Shanghai"),
  limits: ProfileLimits.prefault({}),
});

export const BrowserProfilePatch = input("BrowserProfilePatch", {
  label: z.string().min(1).max(100).nullable().optional(),
  limits: ProfileLimits.nullable().optional(),
  proxy_id: z.int().nullable().optional().describe("Proxy phải đã được Bên A duyệt, nếu không → 422"),
  clear_proxy: z.boolean().default(false),
  host_id: z.string().nullable().optional().describe("Chỉ đổi được khi profile đang dừng"),
});

const profileListShape = {
  id: z.int(),
  site: z.string(),
  label: z.string(),
  account_label: z.string(),
  host_id: z.string(),
  engine: z.string(),
  proxy_id: z.int().nullable(),
  proxy_label: z.string().nullable(),
  status: ProfileStatus,
  running: z.boolean().describe("Trình duyệt của profile đang mở trên máy chủ (theo heartbeat)"),
  session_checked_at: nullableDatetime(),
  session_ok: z.boolean().nullable(),
  pages_today: z.int(),
  pages_limit: z.int(),
  open_task_count: z.int(),
  cooldown_until: nullableDatetime(),
  last_used_at: nullableDatetime(),
  last_error: z.string().nullable(),
};

export const BrowserProfileListItem = model("BrowserProfileListItem", z.object(profileListShape));

export const SessionCheckEntry = model(
  "SessionCheckEntry",
  z.object({ checked_at: datetime(), ok: z.boolean(), note: z.string().nullable() }),
);

export const BrowserProfileDetail = model(
  "BrowserProfileDetail",
  z.object({
    ...profileListShape,
    locale: z.string(),
    timezone: z.string(),
    window_size: z.string(),
    limits: ProfileLimits,
    created_at: datetime(),
    session_history: z.array(SessionCheckEntry),
  }),
);

export const CookieDomainSummary = model(
  "CookieDomainSummary",
  z.object({ domain: z.string(), count: z.int(), http_only: z.int(), session: z.int() }),
);

export const CookieSummary = model(
  "CookieSummary",
  z.object({ total: z.int(), domains: z.array(CookieDomainSummary) }),
);

export const SlotState = z.enum(["crawling", "idle", "login_needed", "cooling_down", "disabled", "error"]);

export const ConcurrencySlot = model(
  "ConcurrencySlot",
  z.object({
    profile_id: z.int(),
    profile_label: z.string(),
    account_label: z.string(),
    host_id: z.string(),
    slot_state: SlotState,
    run_id: z.int().nullable(),
    run_label: z.string().nullable(),
    query_log_id: z.int().nullable(),
    query_text: z.string().nullable(),
    started_at: nullableDatetime(),
    pages_today: z.int(),
    pages_limit: z.int(),
  }),
);

export const ProxyBulkCreate = input("ProxyBulkCreate", {
  text: z
    .string()
    .min(1)
    .max(200_000)
    .describe("Mỗi dòng một proxy: `scheme://user:pass@host:port` hoặc `host:port[:user:pass]`"),
  label_prefix: z.string().default("proxy"),
});

export const ProxyLineError = model("ProxyLineError", z.object({ line: z.int(), reason: z.string() }));

export const ProxyBulkResult = model(
  "ProxyBulkResult",
  z.object({ added: z.int(), errors: z.array(ProxyLineError) }),
);

export const ProxyOut = model(
  "ProxyOut",
  z.object({
    id: z.int(),
    label: z.string(),
    url_masked: z.string().describe("Mật khẩu luôn được che"),
    scheme: z.enum(["http", "https", "socks5"]),
    status: ProxyStatus,
    exit_ip: z.union([z.ipv4(), z.ipv6()]).nullable(),
    country: z.string().nullable(),
    latency_ms: z.int().nullable(),
    last_error: z.string().nullable(),
    checked_at: nullableDatetime(),
    enabled: z.boolean(),
    approved_at: nullableDatetime(),
    approved_by: z.string().nullable(),
    approval_ref: z.string().nullable(),
    assigned_profile_count: z.int(),
  }),
);

export const WebsiteProxyUse = z.enum(["fallback", "always"]);

export const WebsiteProxyOut = model(
  "WebsiteProxyOut",
  z.object({
    proxy_id: z.int().nullable().describe("Proxy dùng cho tải trang website; null = không dùng"),
    label: z.string().nullable(),
    use: WebsiteProxyUse.describe("fallback: chỉ khi tải thẳng bị chặn/lỗi; always: mọi trang"),
  }),
);

export const WebsiteProxyPut = input(
  "WebsiteProxyPut",
  { proxy_id: z.int().nullable(), use: WebsiteProxyUse.default("fallback") },
  "Chọn proxy đã được Bên A duyệt cho tải trang website (tạo version cấu hình sources mới); null = tắt.",
);

export const ProxyPatch = input("ProxyPatch", { label: z.string().min(1).max(100).nullable().optional() });

export const ProxyApprove = input("ProxyApprove", {
  approval_ref: z.string().min(3).max(500).describe("Tham chiếu email/Zalo duyệt của Bên A (HĐ 6.4, 15.2)"),
});

export const BrowserHostOut = model(
  "BrowserHostOut",
  z.object({
    id: z.string(),
    capacity: z.int(),
    running: z.int(),
    status: HostStatus,
    version: z.string().nullable(),
    last_seen_at: nullableDatetime(),
  }),
);

export const BrowserHostPatch = input("BrowserHostPatch", { capacity: z.int().min(1).max(64) });
