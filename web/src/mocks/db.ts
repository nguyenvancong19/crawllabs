import type { components } from "@/api/schema";
import type {
  BrowserHostOut, BrowserProfileDetail, ConfigVersionBody, ExportListItem, HumanTaskItem, LlmProviderOut, RunDetail,
  RunListItem, SourceCredentialOut, UserOut,
} from "@/api/types";

import { initialConfigVersions, initialLlmProviders, initialSourceCredentials } from "./fixtures-admin";
import { initialHosts, initialHumanTasks, initialProfiles, initialResolveQueues } from "./fixtures-browser";
import { RUNS, USERS } from "./fixtures";

type ProxyOut = components["schemas"]["ProxyOut"];
type WebsiteProxyOut = components["schemas"]["WebsiteProxyOut"];

/** Mutable in-memory backend for MSW. Reset between tests via resetMockDb(). */
export interface MockDb {
  runs: RunDetail[];
  exports: ExportListItem[];
  configs: ConfigVersionBody[];
  llm: LlmProviderOut[];
  credentials: SourceCredentialOut[];
  users: UserOut[];
  profiles: BrowserProfileDetail[];
  hosts: BrowserHostOut[];
  humanTasks: HumanTaskItem[];
  resolveQueues: Map<number, string[]>;
  idempotency: Map<string, number>;
  proxies: ProxyOut[];
  websiteProxy: WebsiteProxyOut;
  nextId: number;
}

export function toDetail(run: RunListItem): RunDetail {
  return {
    ...run,
    config_versions: { keywords: 101, sources: 111, llm: 121, classify: 130, risk: 141, scoring: 150, export: 161, budget: 171, notify: 181 },
    criteria: {},
    extra_keywords: [],
    failure_reason: run.status === "failed" ? "Hết ngân sách DataForSEO của lần chạy (BUDGET_EXCEEDED)." : null,
    reference_list_id: null,
    sources: ["baidu", "bing_cn"],
  };
}

const RUNNING: RunListItem = {
  id: 13, label: "Shiseido · Thâm Quyến · #13", status: "running", has_open_human_task: false, archived_at: null,
  brand_keys: ["shiseido"], city_key: "shenzhen", supplier_types: ["wholesaler", "distributor"], mode: "realtime",
  created_at: "2026-10-12T01:00:00Z", started_at: "2026-10-12T01:00:03Z", finished_at: null,
  progress: { queries: { total: 48, ok: 14, error: 1, blocked: 1, waiting: 0, pending: 32 }, suppliers: 9, shortlist: 4, snapshot_seq: 1, cost_usd: 0.19 },
};

function createDb(): MockDb {
  return {
    runs: [RUNNING, ...RUNS].map(toDetail),
    exports: [
      { export_id: 2, format: "xlsx", link_mode: "ui", snapshot_seq: 3, status: "ready", created_at: "2026-10-05T04:10:00Z", created_by: "operator@example.com", download_url: "https://files.example.com/exports/run-12-snap-3.xlsx?X-Amz-Expires=3600" },
      { export_id: 1, format: "csv", link_mode: "signed", snapshot_seq: 2, status: "failed", created_at: "2026-10-05T03:25:00Z", created_by: "operator@example.com", download_url: null },
    ],
    configs: initialConfigVersions(),
    llm: initialLlmProviders(),
    credentials: initialSourceCredentials(),
    users: Object.values(USERS),
    profiles: initialProfiles(),
    hosts: initialHosts(),
    humanTasks: initialHumanTasks(),
    resolveQueues: initialResolveQueues(),
    idempotency: new Map(),
    proxies: [],
    websiteProxy: { proxy_id: null, label: null, use: "fallback" },
    nextId: 100,
  };
}

export const db: MockDb = createDb();

export function resetMockDb(): void {
  Object.assign(db, createDb());
}

export function nextId(): number {
  db.nextId += 1;
  return db.nextId;
}

export function replaceRun(updated: RunDetail): void {
  db.runs = db.runs.map((run) => (run.id === updated.id ? updated : run));
}

export function findRun(id: number): RunDetail | undefined {
  return db.runs.find((run) => run.id === id);
}

/** Offset cursor paging: the cursor is the stringified start index. */
export function paginate<T>(items: T[], cursor: string | null, limit: number): { items: T[]; next_cursor: string | null; total: number } {
  const start = Number(cursor ?? 0) || 0;
  const end = start + limit;
  return { items: items.slice(start, end), next_cursor: end < items.length ? String(end) : null, total: items.length };
}

/** Caller from the mock bearer token `mock.<userId>.<ts>`. */
export function userOf(request: Request): UserOut | undefined {
  const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/, "") ?? "";
  const id = Number(token.split(".")[1]);
  return db.users.find((user) => user.id === id);
}

export function roleOf(request: Request): UserOut["role"] | null {
  return userOf(request)?.role ?? null;
}
