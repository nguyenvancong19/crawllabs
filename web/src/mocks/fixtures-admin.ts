import type {
  ConfigKind, ConfigVersionBody, LlmProviderOut, SourceCredentialOut, SourceHealthOut, UsageResponse, UsageRow,
} from "@/api/types";

export const CONFIG_KINDS: ConfigKind[] = [
  "keywords", "sources", "llm", "classify", "risk", "scoring", "export", "budget", "notify",
];

const BODIES: Record<ConfigKind, Record<string, unknown>> = {
  keywords: {
    templates: ["{brand_cn} 批发 {city_cn}", "{brand_cn} 一级代理 {city_cn}", "{brand_cn} 货源"],
    max_queries_per_run: 120,
  },
  sources: { serp: { baidu: { enabled: true, pages: 3 }, bing_cn: { enabled: true, pages: 2 } }, alibaba1688: { enabled: true } },
  llm: { extract: { provider: "anthropic", model: "claude-haiku-4-5" }, classify: { provider: "openai", model: "gpt-5-mini" } },
  classify: { min_confidence: 0.6, types: ["wholesaler", "distributor", "trading", "supply_chain", "oem", "retail"] },
  risk: { rules: { fake_brand: { level: "critical", keywords: ["A货", "高仿"] }, no_license: { level: "warning" } } },
  scoring: { weights: { brand_match: 0.35, legitimacy: 0.25, contactability: 0.2, wholesale_signals: 0.2 }, shortlist_size: 25 },
  export: { columns: ["rank", "name", "legal_name", "type", "score", "phones", "website"], link_mode: "ui" },
  budget: { month_usd: { dataforseo: 50, llm: 30 }, run_usd: { dataforseo: 5, llm: 3 }, warn_at: 0.8 },
  notify: { email: { enabled: false, to: [] }, on: ["run.completed", "budget.exceeded"] },
};

export type MockConfigVersion = ConfigVersionBody;

function version(kind: ConfigKind, id: number, active: boolean, body: Record<string, unknown>, note: string | null): MockConfigVersion {
  return {
    id, kind, body, note, is_active: active, schema_ver: "1",
    sha256: `${kind}-${id}`.padEnd(64, "0"),
    created_at: active ? "2026-10-04T09:00:00Z" : "2026-09-28T09:00:00Z",
    created_by: "admin@example.com",
  };
}

export function initialConfigVersions(): MockConfigVersion[] {
  return CONFIG_KINDS.flatMap((kind, i) => {
    const id = 100 + i * 10;
    const body = BODIES[kind];
    const older = version(kind, id, false, body, "Bản khởi tạo");
    const current = version(kind, id + 1, true, body, "Điều chỉnh sau lần chạy #10");
    return kind === "scoring"
      ? [current, older, version(kind, id + 2, false, { ...body, shortlist_size: 30 }, "Thử shortlist 30")]
      : [current, older];
  });
}

export function initialLlmProviders(): LlmProviderOut[] {
  return [
    { name: "anthropic", api_base: null, has_secret: true, updated_at: "2026-10-01T08:00:00Z" },
    { name: "openai", api_base: null, has_secret: false, updated_at: null },
    { name: "deepseek", api_base: "https://api.deepseek.com", has_secret: false, updated_at: null },
  ];
}

export function initialSourceCredentials(): SourceCredentialOut[] {
  return [{ source: "dataforseo", label: "DataForSEO (Baidu/Bing SERP)", has_secret: false, updated_at: null }];
}

export const SOURCE_HEALTH: SourceHealthOut[] = [
  { key: "baidu", label: "Baidu", state: "closed", consecutive_failures: 0, last_reason: null, opened_at: null, open_until: null },
  { key: "bing_cn", label: "Bing CN", state: "half_open", consecutive_failures: 3, last_reason: "PROVIDER_ERROR", opened_at: "2026-10-05T02:40:00Z", open_until: "2026-10-05T02:45:00Z" },
  { key: "alibaba1688", label: "1688", state: "open", consecutive_failures: 7, last_reason: "CAPTCHA", opened_at: "2026-10-05T02:50:00Z", open_until: "2026-10-05T03:20:00Z" },
  { key: "domain:supplier3.example.cn", label: "supplier3.example.cn", state: "closed", consecutive_failures: 1, last_reason: "TIMEOUT", opened_at: null, open_until: null },
];

const USD_TO_VND = 26_000;

function usageRow(bucket: string, service: string, units: number, unitKind: string, cost: number, runId: number | null): UsageRow {
  return { bucket, service, units, unit_kind: unitKind, cost_usd: cost, cost_vnd: cost * USD_TO_VND, run_id: runId };
}

export function usageFor(groupBy: string): UsageResponse {
  const rows: UsageRow[] =
    groupBy === "service"
      ? [usageRow("dataforseo", "dataforseo", 1240, "task", 2.48, null), usageRow("llm", "llm", 1_820_000, "token", 1.36, null)]
      : groupBy === "run"
        ? [usageRow("#12", "all", 610, "task", 0.84, 12), usageRow("#11", "all", 402, "task", 0.52, 11), usageRow("#10", "all", 30, "task", 0.02, 10)]
        : ["2026-10-02", "2026-10-03", "2026-10-05"].flatMap((day, i) => [
            usageRow(day, "dataforseo", 200 + i * 150, "task", 0.4 + i * 0.3, null),
            usageRow(day, "llm", 300_000 + i * 120_000, "token", 0.22 + i * 0.1, null),
          ]);
  const totalUsd = rows.reduce((sum, row) => sum + row.cost_usd, 0);
  return {
    rows,
    totals: { cost_usd: totalUsd, cost_vnd: totalUsd * USD_TO_VND },
    budget: [
      { scope: "month", service: "dataforseo", limit_usd: 50, used_usd: 41.2, reserved_usd: 2.5 },
      { scope: "month", service: "llm", limit_usd: 30, used_usd: 9.8, reserved_usd: 0.4 },
      { scope: "run", service: "dataforseo", limit_usd: 5, used_usd: 0.84, reserved_usd: 0.3 },
    ],
  };
}
