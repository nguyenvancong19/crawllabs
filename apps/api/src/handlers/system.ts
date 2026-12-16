/**
 * Meta, readiness, provider secrets (LLM and data sources), LLM smoke test, spend, source health
 * and the human-task inbox (SAD 08 §8.3 "Metadata", "LLM, chi phí, lịch, hệ thống").
 */
import type { LlmProviderOut, LlmTestRequest, LlmTestResult, Meta, Ready, RegionItem, SecretPut, SourceCredentialPut, SourceHealthOut, UsageResponse } from "@sourcinghub/contracts";
import {
  nexscopeSecretName,
  budgetConfigSchema,
  classifyConfigSchema,
  hasSubRegions,
  llmConfigSchema,
  regionChildren,
  regionNameVi,
  packRegionCodes,
  riskConfigSchema,
  sourcesConfigSchema,
  type BudgetConfig,
} from "@sourcinghub/core";
import { listSecretNames, listSourceHealth, monthSpend, usageRows } from "@sourcinghub/db";
import { createModelResolver, redactSecrets, resolveAllowed } from "@sourcinghub/infra";
import { DataForSeoError } from "@sourcinghub/sources";
import { generateText } from "ai";
import { sql } from "kysely";
import type { z } from "zod";

import { currentUser } from "../auth/authorize.ts";
import { activeConfigBody, type AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { isoOrNull } from "./format.ts";
import { IMPLEMENTED_SOURCES, LABELS, SOURCE_CREDENTIALS, SOURCE_LABELS } from "./labels.ts";
import { activeKeywords } from "./runs.ts";

const LLM_TEST_TIMEOUT_MS = 30_000;
// Some providers require at least 16 output tokens even for a one-word connectivity check.
const LLM_TEST_MAX_OUTPUT_TOKENS = 64;
const DAY_MS = 86_400_000;

function secretsOf(ctx: AppContext) {
  if (!ctx.secrets) throw new ApiError(503, "Máy chủ chưa đặt SECRETS_KEK nên không lưu được khóa API.", "SECRETS_DISABLED");
  return ctx.secrets;
}

async function activeBudget(ctx: AppContext): Promise<BudgetConfig> {
  return budgetConfigSchema.parse(await activeConfigBody(ctx.db, "budget"));
}

async function meta(ctx: AppContext): Promise<z.infer<typeof Meta>> {
  const keywords = await activeKeywords(ctx.db);
  const sources = sourcesConfigSchema.parse(await activeConfigBody(ctx.db, "sources")) as Record<string, { enabled?: boolean }>;
  const classify = classifyConfigSchema.parse(await activeConfigBody(ctx.db, "classify"));
  const risk = riskConfigSchema.parse(await activeConfigBody(ctx.db, "risk"));
  const typeLabels = LABELS.supplier_type!;
  return {
    brands: Object.entries(keywords.brands).map(([key, b]) => ({ key, name_cn: b.name_cn, name_en: b.name_en })),
    cities: Object.entries(keywords.cities).map(([key, c]) => ({ key, label: c.name_vi ?? c.name_cn })),
    supplier_types: Object.keys(keywords.supplier_types).map((key) => ({ key, label: typeLabels[key] ?? key })),
    query_packs: Object.entries(keywords.query_packs)
      .sort(([a, x], [b, y]) => x.priority - y.priority || a.localeCompare(b))
      .map(([key, p]) => ({ key, label: p.label, priority: p.priority, default: p.default, caution: p.caution ?? null, cities: p.cities, region_codes: packRegionCodes(keywords, p.cities), queries: p.queries })),
    sources: Object.entries(SOURCE_LABELS).map(([key, s]) => ({
      key,
      label: IMPLEMENTED_SOURCES.has(key) ? s.label : `${s.label} (chưa hỗ trợ)`,
      enabled: IMPLEMENTED_SOURCES.has(key) && sources[key]?.enabled !== false,
      requires_account: s.requiresAccount,
    })),
    labels: { ...LABELS, supplier_type: { ...typeLabels, ...Object.fromEntries(classify.labels.map((l) => [l, typeLabels[l] ?? l])) } },
    risk_rules: Object.fromEntries(risk.rules.map((r) => [r.id, { label: r.message, level: r.level, description: r.message }])),
    currency: { usd_to_vnd: (await activeBudget(ctx)).usd_to_vnd },
  };
}

async function ready(ctx: AppContext): Promise<z.infer<typeof Ready>> {
  const check = async (fn: () => Promise<unknown>) => fn().then(() => "up" as const, () => "down" as const);
  const checks = {
    database: await check(() => sql`SELECT 1`.execute(ctx.db)),
    queue: await check(() => sql`SELECT 1 FROM graphile_worker.jobs LIMIT 1`.execute(ctx.db)),
    blob: await check(() => ctx.blob.exists("healthcheck/ready.txt")),
  };
  return { status: Object.values(checks).every((c) => c === "up") ? "up" : "down", checks };
}

async function usage(ctx: AppContext, userId: number, q: { from?: string; to?: string; group_by: "day" | "month" | "run" | "service"; run_id?: number; service?: string }): Promise<z.infer<typeof UsageResponse>> {
  const to = q.to ? new Date(q.to) : new Date(Date.now() + DAY_MS);
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 31 * DAY_MS);
  const budget = await activeBudget(ctx);
  const rate = budget.usd_to_vnd;
  const rows = await usageRows(ctx.db, { from, to, createdBy: userId, groupBy: q.group_by, ...(q.run_id !== undefined && { runId: q.run_id }), ...(q.service && { service: q.service }) });
  const totals: Record<string, number> = { cost_usd: 0, cost_vnd: 0 };
  for (const row of rows) {
    totals.cost_usd! += row.costUsd;
    const group = row.service.split(":", 1)[0]!;
    totals[`${group}_usd`] = (totals[`${group}_usd`] ?? 0) + row.costUsd;
  }
  totals.cost_vnd = Math.round(totals.cost_usd! * rate);
  const spend = await monthSpend(ctx.db);
  return {
    rows: rows.map((r) => ({ bucket: r.bucket, run_id: r.runId, service: r.service, units: r.units, unit_kind: r.unitKind, cost_usd: r.costUsd, cost_vnd: Math.round(r.costUsd * rate) })),
    totals,
    budget: (["serp", "llm"] as const).map((group) => {
      const used = spend.find((s) => s.group === group);
      return { scope: "month" as const, service: group, limit_usd: budget.per_month[group], used_usd: used?.usedUsd ?? 0, reserved_usd: used?.reservedUsd ?? 0 };
    }),
  };
}

async function testLlm(ctx: AppContext, body: z.infer<typeof LlmTestRequest>): Promise<z.infer<typeof LlmTestResult>> {
  const llm = llmConfigSchema.parse(await activeConfigBody(ctx.db, "llm"));
  if (!llm.providers[body.provider]) throw new ApiError(422, `Provider "${body.provider}" chưa khai báo trong cấu hình llm.`, "UNKNOWN_PROVIDER");
  const apiBase = llm.providers[body.provider]!.api_base;
  if (apiBase) {
    // The provider key is sent to api_base: never to an internal or link-local address.
    try {
      await resolveAllowed(new URL(apiBase).hostname);
    } catch {
      return { ok: false, latency_ms: null, error: "api_base trỏ tới địa chỉ nội bộ hoặc không phân giải được; bị chặn." };
    }
  }
  const started = Date.now();
  try {
    const model = await createModelResolver(llm, secretsOf(ctx))(`${body.provider}/${body.model}`);
    await generateText({ model, prompt: "Reply with the single word OK.", maxOutputTokens: LLM_TEST_MAX_OUTPUT_TOKENS, maxRetries: 0, abortSignal: AbortSignal.timeout(LLM_TEST_TIMEOUT_MS) });
    return { ok: true, latency_ms: Date.now() - started, error: null };
  } catch (error) {
    return { ok: false, latency_ms: null, error: redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500) };
  }
}

export function systemHandlers(ctx: AppContext): Handlers {
  return {
    ready: () => ready(ctx),

    get_meta: () => meta(ctx),

    list_regions: async (request): Promise<z.infer<typeof RegionItem>[]> => {
      const { parent } = request.query as { parent?: string };
      return regionChildren(parent ?? null).map((r) => ({
        code: r.code,
        name: r.name,
        name_vi: regionNameVi(r.code),
        level: r.level,
        has_children: r.level < 3 && hasSubRegions(r.code),
      }));
    },

    list_llm_providers: async (): Promise<z.infer<typeof LlmProviderOut>[]> => {
      const llm = llmConfigSchema.parse(await activeConfigBody(ctx.db, "llm"));
      const stored = new Map((await listSecretNames(ctx.db)).map((s) => [s.provider, s.updatedAt]));
      return Object.entries(llm.providers).map(([name, p]) => ({ name, api_base: p.api_base ?? null, has_secret: stored.has(p.secret), updated_at: isoOrNull(stored.get(p.secret)) }));
    },

    put_llm_provider_secret: async (request) => {
      const { name } = request.params as { name: string };
      const llm = llmConfigSchema.parse(await activeConfigBody(ctx.db, "llm"));
      const provider = llm.providers[name];
      if (!provider) throw new ApiError(404, `Provider "${name}" chưa khai báo trong cấu hình llm.`, "UNKNOWN_PROVIDER");
      await secretsOf(ctx).put(provider.secret, (request.body as z.infer<typeof SecretPut>).api_key.trim(), currentUser(request).id);
    },

    test_llm: (request) => testLlm(ctx, request.body as z.infer<typeof LlmTestRequest>),

    get_nexscope_credentials: async (request) => {
      const name = nexscopeSecretName(currentUser(request).id);
      const row = await ctx.db.selectFrom("provider_secret").select("updated_at").where("provider", "=", name).executeTakeFirst();
      return { source: "nexscope", label: "Nexscope 1688 — khóa riêng của bạn", has_secret: !!row, updated_at: isoOrNull(row?.updated_at) };
    },
    put_nexscope_credentials: async (request) => {
      const key = (request.body as z.infer<typeof SecretPut>).api_key.trim();
      if (!/^[a-zA-Z0-9_.-]{8,500}$/.test(key)) throw new ApiError(422, "API key không đúng định dạng.", "INVALID_INPUT");
      await secretsOf(ctx).put(nexscopeSecretName(currentUser(request).id), key, currentUser(request).id);
      // Saving never sends a potentially billable validation request.
    },
    delete_nexscope_credentials: async (request) => {
      await ctx.db.deleteFrom("provider_secret").where("provider", "=", nexscopeSecretName(currentUser(request).id)).execute();
    },
    list_source_credentials: async () => {
      const stored = new Map((await listSecretNames(ctx.db)).map((s) => [s.provider, s.updatedAt]));
      return Object.entries(SOURCE_CREDENTIALS).map(([source, label]) => ({ source, label, has_secret: stored.has(source), updated_at: isoOrNull(stored.get(source)) }));
    },

    put_source_credentials: async (request) => {
      const { source } = request.params as { source: string };
      const body = request.body as z.infer<typeof SourceCredentialPut>;
      const login = body.login.trim();
      const store = secretsOf(ctx);
      // Checked before saving (free call): a wrong account would otherwise fail every query of the next run.
      try {
        await ctx.checkDataForSeo(login, body.password);
      } catch (error) {
        if (error instanceof DataForSeoError && error.accountProblem) {
          throw new ApiError(422, error.operatorHint, "INVALID_CREDENTIALS", { errors: [{ path: "body.password", message: error.operatorHint }] });
        }
        throw new ApiError(502, "Không kiểm tra được tài khoản với DataForSEO (lỗi mạng hoặc dịch vụ đang lỗi). Thử lại sau.", "PROVIDER_UNREACHABLE");
      }
      // Stored exactly as the worker reads it: {"login": "...", "password": "..."}.
      await store.put(source, JSON.stringify({ login, password: body.password }), currentUser(request).id);
      // Failures under the old account must not keep the search sources paused.
      await ctx.db.deleteFrom("source_health").where("key", "in", ["src:baidu", "src:bing_cn"]).execute();
    },

    list_source_health: async (): Promise<z.infer<typeof SourceHealthOut>[]> =>
      (await listSourceHealth(ctx.db)).map((h) => ({
        key: h.key,
        label: h.key.startsWith("src:") ? (SOURCE_LABELS[h.key.slice(4)]?.label ?? h.key.slice(4)) : h.key.replace(/^dom:/, ""),
        state: h.state as "closed" | "open" | "half_open",
        consecutive_failures: h.consecutive_failures,
        opened_at: isoOrNull(h.opened_at),
        open_until: isoOrNull(h.open_until),
        last_reason: h.last_reason,
      })),

    get_usage: (request) => usage(ctx, currentUser(request).id, request.query as Parameters<typeof usage>[2]),

  };
}

export const healthHandlers: Handlers = { health: async () => ({ status: "ok" as const }) };
