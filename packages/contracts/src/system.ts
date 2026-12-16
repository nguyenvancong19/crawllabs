/** Meta, LLM providers, usage, schedules, source health, health checks. */
import { z } from "zod";

import { CircuitState, datetime, input, model, nullableDatetime, RiskLevel } from "./common.ts";

export const LabeledKey = model("LabeledKey", z.object({ key: z.string(), label: z.string() }));

export const BrandMeta = model("BrandMeta", z.object({ key: z.string(), name_cn: z.string(), name_en: z.string() }));

export const QueryPackMeta = model("QueryPackMeta", z.object({
  key: z.string(),
  label: z.string(),
  priority: z.int(),
  default: z.boolean(),
  caution: z.string().nullable(),
  cities: z.array(z.string()).describe("Chỉ dùng cho run ở các thành phố này; rỗng = mọi thành phố"),
  region_codes: z.array(z.string()).describe("Mã vùng của các thành phố đó: run nhắm vào quận / huyện bên trong cũng dùng gói"),
  queries: z.array(z.string()),
}));

export const SourceMeta = model(
  "SourceMeta",
  z.object({ key: z.string(), label: z.string(), enabled: z.boolean(), requires_account: z.boolean() }),
);

export const RiskRuleMeta = model(
  "RiskRuleMeta",
  z.object({ label: z.string(), level: RiskLevel, description: z.string() }),
);

export const RegionItem = model(
  "RegionItem",
  z.object({
    code: z.string().describe("Mã hành chính: 2 số tỉnh, 4 số thành phố, 6 số quận/huyện — dùng làm city_key"),
    name: z.string(),
    name_vi: z.string().nullable(),
    level: z.int().min(1).max(3),
    has_children: z.boolean(),
  }),
);

export const CurrencyMeta = model("CurrencyMeta", z.object({ usd_to_vnd: z.number() }));

export const Meta = model(
  "Meta",
  z.object({
    brands: z.array(BrandMeta),
    cities: z.array(LabeledKey),
    supplier_types: z.array(LabeledKey),
    query_packs: z.array(QueryPackMeta),
    sources: z.array(SourceMeta),
    labels: z
      .record(z.string(), z.record(z.string(), z.string()))
      .describe(
        "Nhãn tiếng Việt theo nhóm enum: run_status, query_status, reason_code, verification_status, " +
          "supplier_type, source_type, flag_level, config_kind, lead_platform, reg_status, " +
          "snapshot_trigger, export_status, human_task_kind, profile_status, proxy_status, host_status",
      ),
    risk_rules: z.record(z.string(), RiskRuleMeta),
    currency: CurrencyMeta,
  }),
);

export const LlmProviderOut = model(
  "LlmProviderOut",
  z.object({
    name: z.string(),
    api_base: z.string().nullable(),
    has_secret: z.boolean(),
    updated_at: nullableDatetime(),
  }),
);

export const SecretPut = input("SecretPut", { api_key: z.string().min(8).max(500) });

export const SourceCredentialOut = model(
  "SourceCredentialOut",
  z.object({
    source: z.string().describe("Nhà cung cấp dữ liệu, ví dụ `dataforseo`"),
    label: z.string(),
    has_secret: z.boolean(),
    updated_at: nullableDatetime(),
  }),
);

export const SourceCredentialPut = input(
  "SourceCredentialPut",
  { login: z.string().min(1).max(200), password: z.string().min(1).max(500) },
  "Tài khoản API của nhà cung cấp (DataForSEO: API login / API password). Không bao giờ được trả lại.",
);

export const LlmTestRequest = input("LlmTestRequest", { provider: z.string(), model: z.string() });

export const LlmTestResult = model(
  "LlmTestResult",
  z.object({ ok: z.boolean(), latency_ms: z.int().nullable(), error: z.string().nullable() }),
);

export const UsageGroupBy = z.enum(["day", "month", "run", "service"]);

export const UsageRow = model(
  "UsageRow",
  z.object({
    bucket: z.string(),
    run_id: z.int().nullable(),
    service: z.string(),
    units: z.int(),
    unit_kind: z.string(),
    cost_usd: z.number(),
    cost_vnd: z.number(),
  }),
);

export const BudgetStatus = model(
  "BudgetStatus",
  z.object({
    scope: z.enum(["run", "month"]),
    service: z.string(),
    limit_usd: z.number(),
    used_usd: z.number(),
    reserved_usd: z.number(),
  }),
);

export const UsageResponse = model(
  "UsageResponse",
  z.object({ rows: z.array(UsageRow), totals: z.record(z.string(), z.number()), budget: z.array(BudgetStatus) }),
);

const DEFAULT_TZ = "Asia/Ho_Chi_Minh";
const runInput = () => z.record(z.string(), z.unknown()).describe("Cùng schema với body `POST /runs`");

export const ScheduleIn = input("ScheduleIn", {
  label: z.string().min(1).max(100),
  cron: z.string(),
  timezone: z.string().default(DEFAULT_TZ),
  input: runInput(),
  enabled: z.boolean().default(true),
});

export const SchedulePatch = input("SchedulePatch", {
  label: z.string().nullable().optional(),
  cron: z.string().nullable().optional(),
  timezone: z.string().nullable().optional(),
  input: z.record(z.string(), z.unknown()).nullable().optional(),
  enabled: z.boolean().nullable().optional(),
});

export const ScheduleOut = model(
  "ScheduleOut",
  z.object({
    id: z.int(),
    label: z.string(),
    cron: z.string(),
    timezone: z.string(),
    input: z.record(z.string(), z.unknown()),
    enabled: z.boolean(),
    last_run_at: nullableDatetime(),
    next_run_at: nullableDatetime(),
  }),
);

export const CronValidateRequest = input("CronValidateRequest", {
  cron: z.string(),
  timezone: z.string().default(DEFAULT_TZ),
});

export const CronValidateResult = model(
  "CronValidateResult",
  z.object({ valid: z.boolean(), error: z.string().nullable().optional(), next_runs: z.array(datetime()) }),
);

export const SourceHealthOut = model(
  "SourceHealthOut",
  z.object({
    key: z.string(),
    label: z.string(),
    state: CircuitState,
    consecutive_failures: z.int(),
    opened_at: nullableDatetime(),
    open_until: nullableDatetime(),
    last_reason: z.string().nullable(),
  }),
);

export const Health = model("Health", z.object({ status: z.literal("ok") }));

const upDown = z.enum(["up", "down"]);
export const Ready = model("Ready", z.object({ status: upDown, checks: z.record(z.string(), upDown) }));
