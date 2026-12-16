import { APIFY_SOURCES, apifyOptions } from "@sourcinghub/core";
/** Runs: create (idempotent), list/detail, cancel/archive/recompute/retry, discovery log, snapshots (SAD 08 §8.3). */
import { randomUUID } from "node:crypto";

import { ExcelBatchInfo } from "@sourcinghub/contracts";
import type { KeywordPreview, KeywordPreviewRequest, QueryLogItem, RecomputeRequest, RunCreate, RunDetail, RunListItem, SnapshotItem } from "@sourcinghub/contracts";
import { brandNameIssue, budgetConfigSchema, canonicalBrandKey, nexscopeSecretName, runQueryPacks, DEFAULT_SERP_DEPTH, keywordVariantsConfig, llmConfigSchema, llmConfigIssues, keywordsConfigSchema, planQueries, requireTargetCity, runKeywords, SERP_SOURCES, sourcesConfigSchema, targetCity, targetLabel, type KeywordsConfig } from "@sourcinghub/core";
import {
  addJob,
  appendRunEvent,
  archiveRun,
  cancelRun,
  claimIdempotent,
  CONFIG_KINDS,
  createRun,
  findIdempotent,
  getRunView,
  getQueryLog,
  listRunQueries,
  listRunViews,
  listSecretNames,
  listProfiles,
  listSnapshots,
  loadConfigVersions,
  overrideRunConfig,
  reopenBlockedQueries,
  reopenFailedRun,
  saveIdempotent,
  type ConfigKind,
  type Db,
  type RunView,
} from "@sourcinghub/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { createModelResolver, filePromptStore, LlmGateway } from "@sourcinghub/infra";

import { currentUser, requireRole } from "../auth/authorize.ts";
import { sha256Hex } from "../auth/tokens.ts";
import { activeConfigBody, type AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { ADMIN_KINDS } from "./configs.ts";
import { decodeCursor, encodeCursor, iso, isoOrNull, notFound } from "./format.ts";
import { IMPLEMENTED_SOURCES, SOURCE_LABELS } from "./labels.ts";

type RunDetailOut = z.infer<typeof RunDetail>;

export async function activeKeywords(db: Db): Promise<KeywordsConfig> {
  return keywordsConfigSchema.parse(await activeConfigBody(db, "keywords"));
}

export function runLabel(run: Pick<RunView, "id" | "brandKeys" | "cityKey">, keywords: KeywordsConfig | null): string {
  const brands = run.brandKeys.map((key) => key.startsWith("product:") ? key.slice(8) : keywords?.brands[key]?.name_en ?? key).join(", ");
  return `${brands} · ${targetLabel(keywords, run.cityKey)} · #${run.id}`;
}

export function progressOut(run: RunView): z.infer<typeof RunListItem>["progress"] {
  return {
    queries: { ...run.progress.queries },
    ...(run.progress.pipeline && { pipeline: run.progress.pipeline }),
    suppliers: run.progress.suppliers,
    shortlist: run.progress.shortlist,
    snapshot_seq: run.progress.snapshotSeq,
    ...(run.progress.apifyCost && {apify_cost:run.progress.apifyCost}),
    cost_usd: Math.round(run.progress.costUsd * 1e6) / 1e6,
    reused_queries: run.progress.reusedQueries,
    saved_usd: Math.round(run.progress.savedUsd * 1e6) / 1e6,
    ...(run.progress.serp && { serp: run.progress.serp }),
    ...(run.progress.alibaba1688 && { alibaba1688: run.progress.alibaba1688 }),
  };
}

export function runListItem(run: RunView, keywords: KeywordsConfig | null): z.infer<typeof RunListItem> {
  const batch = ExcelBatchInfo.safeParse(run.criteria.excel_batch);
  return {
    ...(batch.success && { excel_batch: batch.data }),
    id: run.id,
    label: runLabel(run, keywords),
    status: run.status as z.infer<typeof RunListItem>["status"],
    has_open_human_task: run.hasOpenHumanTask,
    archived_at: isoOrNull(run.archivedAt),
    brand_keys: [...run.brandKeys],
    city_key: run.cityKey,
    supplier_types: [...run.supplierTypes],
    mode: run.mode as "realtime" | "batch",
    created_at: iso(run.createdAt),
    started_at: isoOrNull(run.startedAt),
    finished_at: isoOrNull(run.finishedAt),
    progress: progressOut(run),
  };
}

export function runDetail(run: RunView, keywords: KeywordsConfig | null): RunDetailOut {
  return {
    ...runListItem(run, keywords),
    config_versions: { ...run.configVersions },
    sources: [...run.sources],
    criteria: { ...run.criteria },
    extra_keywords: [...run.extraKeywords],
    failure_reason: run.failureReason,
    reference_list_id: run.referenceListId,
  };
}

async function loadRun(ctx: AppContext, runId: number): Promise<RunView> {
  return (await getRunView(ctx.db, runId)) ?? notFound(`run #${runId}`);
}

async function detailOf(ctx: AppContext, runId: number): Promise<RunDetailOut> {
  return runDetail(await loadRun(ctx, runId), await activeKeywords(ctx.db));
}

/** Sources whose queries are frozen at run start (keyword-wave in the worker). */
const PLANNED_SOURCES = new Set<string>([...SERP_SOURCES, "alibaba1688", ...APIFY_SOURCES]);

type RunTargetsInput = Pick<z.infer<typeof RunCreate>, "brand_keys" | "city_key" | "supplier_types" | "query_packs">;

/** The requested sources, or every enabled and implemented one. */
async function resolveSources(ctx: AppContext, requested: readonly string[] | null | undefined): Promise<string[]> {
  if (requested?.length) return [...requested];
  const sourcesConfig = sourcesConfigSchema.parse(await activeConfigBody(ctx.db, "sources")) as Record<string, { enabled?: boolean }>;
  return Object.keys(SOURCE_LABELS).filter((key) => sourcesConfig[key]?.enabled !== false && IMPLEMENTED_SOURCES.has(key) && !SOURCE_LABELS[key]!.requiresAccount);
}

/** Brands, area, supplier types and sources must exist in the active configs. */
function targetErrors(keywords: KeywordsConfig, body: RunTargetsInput, sources: readonly string[]) {
  const errors = [
    // Free-form brands are local to this run; configured brands remain suggestions.
    ...body.brand_keys.flatMap((key, i) => {
      const issue = key.startsWith("product:") ? null : brandNameIssue(keywords, key);
      return issue ? [{ path: `body.brand_keys.${i}`, message: issue }] : [];
    }),
    ...(targetCity(keywords, body.city_key) ? [] : [{ path: "body.city_key", message: `Không có thành phố hoặc mã khu vực "${body.city_key}"` }]),
    ...body.supplier_types.filter((k) => !keywords.supplier_types[k] && !(body.brand_keys.some(b => b.startsWith("product:")) && k === "oem")).map((k, i) => ({ path: `body.supplier_types.${i}`, message: `Không có loại hình "${k}"` })),
    ...sources.filter((s) => !SOURCE_LABELS[s]).map((s, i) => ({ path: `body.sources.${i}`, message: `Nguồn "${s}" không tồn tại` })),
    ...(body.query_packs ?? []).flatMap((k, i) => (keywords.query_packs[k] ? [] : [{ path: `body.query_packs.${i}`, message: `Không có gói truy vấn "${k}"` }])),
  ];
  if (sources.length === 0) errors.push({ path: "body.sources", message: "Chưa có nguồn nào đang bật" });
  return errors;
}

const invalidInput = (errors: readonly { path: string; message: string }[]) => new ApiError(422, "Dữ liệu không hợp lệ.", "INVALID_INPUT", { errors });

/** Validates keys against the active configs and resolves the default source list. */
export async function checkRunInput(ctx: AppContext, request: FastifyRequest, body: z.infer<typeof RunCreate>): Promise<string[]> {
  if (body.sourcing) body.brand_keys = ["product:" + body.sourcing.product_type];
  if (body.brand_keys.some(k => k.startsWith("product:")) && !body.sourcing) throw invalidInput([{path:"body.sourcing",message:"Thiếu thông tin sản phẩm."}]);
  if (!body.brand_keys.length) throw invalidInput([{path:"body.product_type",message:"Nhập loại sản phẩm."}]);
  const sources = await resolveSources(ctx, body.sources);
  const errors = targetErrors(runKeywords(await activeKeywords(ctx.db), body.brand_keys, body.extra_keywords, body.sourcing), body, sources);
  // Without the account every search query would fail (and trip the source's circuit breaker).
  const serp = sources.some((source) => (SERP_SOURCES as readonly string[]).includes(source));
  if (serp && !(await listSecretNames(ctx.db)).some((s) => s.provider === "dataforseo")) {
    errors.push({ path: "body.sources", message: "Chưa nhập tài khoản DataForSEO (Cài đặt → Nguồn dữ liệu) nên chưa tìm Baidu/Bing được" });
  }
  if (sources.some(s => (APIFY_SOURCES as readonly string[]).includes(s))) {
    if (!process.env.APIFY_TOKEN?.trim()) errors.push({ path: "body.sources", message: "Chưa cấu hình APIFY_TOKEN trên máy chủ API và worker." });
    try {
      const options = apifyOptions(body.criteria);
      if (options.browser_enrich && options.max_browser_shops > 0 && sources.some(s => ["apify_1688_search","apify_1688_wholesale"].includes(s)) && (!ctx.secrets || !(await listProfiles(ctx.db, {site:"alibaba1688"})).some(p => p.status !== "disabled"))) errors.push({path:"body.sources", message:"Bổ sung qua browser-host cần profile 1688 đã đăng nhập. Tạo profile hoặc tắt bổ sung bằng browser-host."});
      if (sources.includes("apify_1688_wholesale") && (!options.product_urls.length || options.product_urls.some(u => !/^https:\/\/detail\.1688\.com\/offer\/\d+\.html(?:\?[^#]*)?$/.test(u)))) errors.push({ path: "body.sources", message: "Wholesale cần URL dạng https://detail.1688.com/offer/123.html." });
    } catch { errors.push({ path: "body.sources", message: "Giới hạn Apify không hợp lệ." }); }
  }
  if (body.alibaba1688_api && !sources.includes("alibaba1688")) errors.push({ path: "body.alibaba1688_api", message: "Chọn nguồn 1688 khi dùng Nexscope." });
  if (sources.includes("alibaba1688") && body.alibaba1688_api) {
    const secret = await ctx.db.selectFrom("provider_secret").select("provider").where("provider", "=", nexscopeSecretName(currentUser(request).id)).executeTakeFirst();
    if (!ctx.secrets || !secret) errors.push({ path: "body.alibaba1688_api", message: "Lưu API key Nexscope của bạn tại Cài đặt → Nguồn dữ liệu trước khi chạy." });
    if (!(sourcesConfigSchema.parse(await activeConfigBody(ctx.db, "sources"))).alibaba1688.nexscope.enabled) errors.push({ path: "body.alibaba1688_api", message: "Nexscope đang bị tắt trong cấu hình nguồn." });
  }
  if (sources.includes("alibaba1688") && (!body.alibaba1688_api || body.alibaba1688_api.enrich)) {
    if (!ctx.secrets || !(await listProfiles(ctx.db, { site: "alibaba1688" })).some((p) => p.status !== "disabled")) {
      errors.push({ path: "body.sources", message: "Chưa có profile 1688. Tạo profile và đăng nhập tại Trình duyệt & Tài khoản trước khi chạy." });
    }
  }
  if (errors.length > 0) throw invalidInput(errors);
  await checkOverrides(ctx, request, body.config_overrides);
  return sources;
}

/** Override versions must exist and match their kind; infrastructure kinds need an admin (spend caps, sources, LLM). */
async function checkOverrides(ctx: AppContext, request: FastifyRequest, overrides: Readonly<Partial<Record<ConfigKind, number>>>): Promise<void> {
  const entries = Object.entries(overrides) as [ConfigKind, number][];
  if (entries.length === 0) return;
  const adminOnly = entries.filter(([kind]) => ADMIN_KINDS.has(kind)).map(([kind]) => kind);
  if (adminOnly.length > 0) requireRole(request, "admin", `Chỉ admin được chọn version cho: ${adminOnly.join(", ")}.`);
  const versions = await loadConfigVersions(ctx.db, entries.map(([, id]) => id));
  const bad = entries.filter(([kind, id]) => !CONFIG_KINDS.includes(kind) || !versions.some((v) => v.id === id && v.kind === kind));
  if (bad.length > 0) {
    throw new ApiError(422, "config_overrides trỏ tới version không tồn tại hoặc sai loại.", "INVALID_INPUT", {
      errors: bad.map(([kind]) => ({ path: `body.config_overrides.${kind}`, message: "Version không tồn tại hoặc không thuộc loại này" })),
    });
  }
}

async function createRunHandler(ctx: AppContext, request: FastifyRequest, reply: FastifyReply): Promise<RunDetailOut> {
  const user = currentUser(request);
  const body = request.body as z.infer<typeof RunCreate>;
  const key = (request.headers as { "idempotency-key"?: string })["idempotency-key"];
  const requestSha = sha256Hex(JSON.stringify(body));
  const sources = await checkRunInput(ctx, request, body);
  const keywords = await activeKeywords(ctx.db);
  // One transaction: the key is reserved, the run created and the response stored together, so a
  // retry (even a concurrent one) can never start a second run.
  const outcome = await ctx.db.transaction().execute(async (tx) => {
    if (key && !(await claimIdempotent(tx, { userId: user.id, endpoint: "create_run", key, requestSha }))) {
      return { kind: "replay" as const, previous: await findIdempotent(tx, user.id, "create_run", key) };
    }
    const id = await createRun(tx, {
      brandKeys: body.brand_keys.map((label) => canonicalBrandKey(keywords, label)),
      cityKey: body.city_key,
      supplierTypes: body.supplier_types,
      extraKeywords: body.extra_keywords,
      sources,
      mode: body.mode,
      criteria: { ...body.criteria, sourcing: body.sourcing, alibaba1688_api: body.alibaba1688_api, excel_batch: undefined, ...(body.reuse_days !== undefined && { reuse_days: body.reuse_days }),
        ...(body.query_packs !== undefined && { query_packs: body.sourcing ? [] : body.query_packs }), unlimited_serp_queries: body.unlimited_serp_queries ?? true, max_queries_per_source: body.max_queries_per_source ?? 100, serp_limits: sources.some(source => source === "baidu" || source === "bing_cn") ? { ...body.serp_limits, max_raw_urls: body.serp_limits?.max_raw_urls ?? 1400, depth_per_query: body.serp_limits?.depth_per_query ?? DEFAULT_SERP_DEPTH, allocation: body.serp_limits?.allocation ?? "balanced", quota_basis: body.serp_limits?.quota_basis ?? "unique" } : undefined },
      configOverrides: body.config_overrides,
      createdBy: user.id,
    });
    await addJob(tx, "keyword_wave", { runId: id }, { queueName: `run:${id}`, maxAttempts: 5, priority: -10 });
    await appendRunEvent(tx, id, { type: "run.status_changed", run_id: id, status: "queued" });
    const detail = runDetail((await getRunView(tx, id))!, keywords);
    if (key) await saveIdempotent(tx, { userId: user.id, endpoint: "create_run", key, requestSha, statusCode: 201, response: detail });
    return { kind: "created" as const, detail };
  });
  if (outcome.kind === "created") return outcome.detail;
  const { previous } = outcome;
  if (!previous || previous.requestSha !== requestSha) throw new ApiError(422, "Idempotency-Key đã dùng cho một yêu cầu khác.", "IDEMPOTENCY_CONFLICT");
  reply.code(200);
  return previous.response as RunDetailOut;
}

const queryOut = (q: Awaited<ReturnType<typeof listRunQueries>>["items"][number]): z.infer<typeof QueryLogItem> => ({
  id: q.id,
  source: q.source,
  query_text: q.queryText,
  origin: q.origin,
  status: q.status as z.infer<typeof QueryLogItem>["status"],
  reason_code: q.reasonCode as z.infer<typeof QueryLogItem>["reason_code"],
  reason_detail: q.reasonDetail,
  attempts: q.attempts,
  result_count: q.resultCount,
  egress: q.egress,
  last_ran_at: isoOrNull(q.lastRanAt),
  next_attempt_at: isoOrNull(q.nextAttemptAt),
  skipped_urls: [...q.skippedUrls],
  ...(q.apify && {apify:q.apify}),
  ...(q.work && { work: q.work }),
  ...(q.attemptLog && {
    attempt_log: q.attemptLog.map((a) => ({
      attempt_no: a.attemptNo,
      status: a.status,
      reason_code: a.reasonCode as z.infer<typeof QueryLogItem>["reason_code"],
      reason_detail: a.reasonDetail,
      result_count: a.resultCount,
      egress: a.egress,
      started_at: iso(a.startedAt),
      finished_at: iso(a.finishedAt),
    })),
  }),
});

type RunParams = { run_id: number };

export function runHandlers(ctx: AppContext): Handlers {
  return {
    create_run: (request, reply) => createRunHandler(ctx, request, reply),

    // The agreed keyword set (HĐ 4.5) before any search is paid for: templates and extra keywords.
    preview_run_keywords: async (request): Promise<z.infer<typeof KeywordPreview>> => {
      const body = request.body as z.infer<typeof KeywordPreviewRequest>;
      if (body.sourcing) body.brand_keys = ["product:" + body.sourcing.product_type];
      if (body.brand_keys.some(key => key.startsWith("product:")) && !body.sourcing) {
        throw invalidInput([{path:"body.sourcing", message:"Thiếu thông tin sản phẩm."}]);
      }
      if (!body.brand_keys.length) {
        throw invalidInput([{path:"body.sourcing.product_type", message:"Nhập loại sản phẩm."}]);
      }
      const keywords = runKeywords(await activeKeywords(ctx.db), body.brand_keys, body.extra_keywords, body.sourcing);
      const sources = await resolveSources(ctx, body.sources);
      const errors = targetErrors(keywords, body, sources);
      if (errors.length > 0) throw invalidInput(errors);
      let variants: string[] = [];
      let note: string | undefined;
      if (body.generate_variants) {
        const llm = keywordVariantsConfig(llmConfigSchema.parse(await activeConfigBody(ctx.db, "llm")));
        if (!ctx.secrets || !keywords.llm_variants.enabled || !llm.tasks.keyword_variants || llmConfigIssues({ ...llm, tasks: { keyword_variants: llm.tasks.keyword_variants } }).length > 0) {
          throw new ApiError(422, "Chưa sẵn sàng sinh biến thể. Kiểm tra cấu hình keyword_variants, model và API key tại Cài đặt → LLM.", "LLM_NOT_READY");
        }
        const gateway = new LlmGateway({ db: ctx.db, llm, budget: budgetConfigSchema.parse(await activeConfigBody(ctx.db, "budget")), prompts: filePromptStore(), resolveModel: createModelResolver(llm, ctx.secrets), timeoutMs: 45_000, maxRetries: 0 });
        const result = await gateway.run({ task: "keyword_variants", runId: null, schemaVersion: "2", schema: z.object({ queries: z.array(z.string()).max(30) }), input: JSON.stringify({
          brands: body.brand_keys.map((key) => keywords.brands[key]), city: requireTargetCity(keywords, body.city_key), supplier_types: body.supplier_types.map((key) => keywords.supplier_types[key]), keywords: body.extra_keywords, max: keywords.llm_variants.max,
        }) });
        if (result.status !== "ok") throw new ApiError(422, result.status === "budget" ? "Đã chạm trần ngân sách LLM." : result.status === "deferred" ? "LLM đang giới hạn tần suất. Thử lại sau." : "Nhà cung cấp LLM chưa trả được biến thể hợp lệ. Kiểm tra model/API key bằng nút kiểm tra LLM.", "LLM_VARIANTS_FAILED");
        variants = result.output.queries;
        note = "Đã sinh bằng LLM. Khi bắt đầu, hệ thống sinh và chốt lại theo cấu hình của lần chạy.";
      }
      const queries = planQueries({
        keywords,
        targets: { brandKeys: body.brand_keys, cityKey: body.city_key, supplierTypes: body.supplier_types },
        sources: sources.filter((source) => PLANNED_SOURCES.has(source)),
        extraKeywords: body.extra_keywords,
        llmVariants: variants,
        queryPacks: runQueryPacks(keywords, body.city_key, body.query_packs),
        maxQueriesPerSource: body.max_queries_per_source ?? 100,
        unlimitedSerpQueries: body.unlimited_serp_queries ?? true,
        interleaveSources: true,
      });
      return {
        area_label: targetLabel(keywords, body.city_key),
        queries: queries.map((q) => ({ source: q.source, text: q.text, origin: q.origin })),
        max_queries_per_source: body.max_queries_per_source ?? 100,
        unlimited_serp_queries: body.unlimited_serp_queries ?? true,
        llm_variants: { enabled: keywords.llm_variants.enabled, max: keywords.llm_variants.max, ...(note && { note }) },
      };
    },

    list_runs: async (request) => {
      const q = request.query as {
        batch_id?: string;
        status?: string;
        brand?: string;
        city?: string;
        created_by?: number;
        has_open_human_task?: boolean;
        include_archived: boolean;
        created_from?: string;
        created_to?: string;
        cursor?: string;
        limit: number;
      };
      const { items, total } = await listRunViews(
        ctx.db,
        {
          ...(q.batch_id && { batchId: q.batch_id }),
          ...(q.status && { status: q.status }),
          ...(q.brand && { brand: q.brand }),
          ...(q.city && { city: q.city }),
          createdBy: currentUser(request).id,
          ...(q.has_open_human_task !== undefined && { hasOpenHumanTask: q.has_open_human_task }),
          includeArchived: q.include_archived,
          ...(q.created_from && { createdFrom: new Date(q.created_from) }),
          ...(q.created_to && { createdTo: new Date(q.created_to) }),
        },
        q.limit,
        decodeCursor(q.cursor),
      );
      const keywords = await activeKeywords(ctx.db);
      const last = items.at(-1);
      return { items: items.map((run) => runListItem(run, keywords)), next_cursor: items.length === q.limit && last ? encodeCursor(last.id) : null, total };
    },

    get_run: async (request) => detailOf(ctx, (request.params as RunParams).run_id),

    cancel_run: async (request) => {
      const { run_id: runId } = request.params as RunParams;
      await loadRun(ctx, runId);
      const cancelled = await ctx.db.transaction().execute(async (tx) => {
        if (!(await cancelRun(tx, runId))) return false;
        await appendRunEvent(tx, runId, { type: "run.status_changed", run_id: runId, status: "cancelled" });
        return true;
      });
      if (!cancelled) throw new ApiError(409, "Run đã kết thúc, không hủy được.", "RUN_NOT_ACTIVE");
      return detailOf(ctx, runId);
    },

    archive_run: async (request) => {
      const { run_id: runId } = request.params as RunParams;
      const run = await loadRun(ctx, runId);
      if (["queued", "running", "partial"].includes(run.status)) throw new ApiError(409, "Run đang chạy: hủy trước rồi mới lưu trữ.", "RUN_ACTIVE");
      await archiveRun(ctx.db, runId);
      return detailOf(ctx, runId);
    },

    recompute_run: async (request) => {
      const { run_id: runId } = request.params as RunParams;
      const body = request.body as z.infer<typeof RecomputeRequest>;
      const run = await loadRun(ctx, runId);
      if (run.status === "queued" || run.status === "draft") throw new ApiError(409, "Run chưa bắt đầu, chưa có gì để tính lại.", "RUN_NOT_STARTED");
      if (run.status === "cancelled") throw new ApiError(409, "Run đã hủy, không tính lại.", "RUN_NOT_ACTIVE");
      await checkOverrides(ctx, request, body.config_overrides);
      const requestId = randomUUID();
      await ctx.db.transaction().execute(async (tx) => {
        await overrideRunConfig(tx, runId, body.config_overrides as Record<string, number>);
        // A run failed in recompute/finalize resumes, so it can still finish and export.
        await reopenFailedRun(tx, runId);
        await addJob(tx, "recompute", { runId, trigger: "recompute", requestId }, { queueName: `run:${runId}`, maxAttempts: 5 });
      });
      return { recompute_request_id: requestId };
    },

    retry_blocked_queries: async (request) => {
      const { run_id: runId } = request.params as RunParams;
      const run = await loadRun(ctx, runId);
      if (run.status === "cancelled" || run.archivedAt) throw new ApiError(409, "Run đã hủy hoặc đã lưu trữ.", "RUN_NOT_ACTIVE");
      const reopened = await ctx.db.transaction().execute(async (tx) => {
        const ids = await reopenBlockedQueries(tx, runId);
        for (const id of ids) await addJob(tx, (await getQueryLog(tx, id))?.source.startsWith("apify_") ? "discover_apify" : (await getQueryLog(tx, id))?.source === "alibaba1688" ? "discover_1688" : "discover", { queryLogId: id }, { jobKey: `discover:${id}`, maxAttempts: 5 });
        if (ids.length > 0) await appendRunEvent(tx, runId, { type: "run.status_changed", run_id: runId, status: "running" });
        return ids.length;
      });
      return { accepted: reopened > 0 };
    },

    list_run_queries: async (request) => {
      const { run_id: runId } = request.params as RunParams;
      const q = request.query as { source?: string; status?: string; expand?: "attempts"; cursor?: string; limit: number };
      await loadRun(ctx, runId);
      const { items, total } = await listRunQueries(
        ctx.db,
        runId,
        { ...(q.source && { source: q.source }), ...(q.status && { status: q.status }) },
        q.limit,
        decodeCursor(q.cursor),
        q.expand === "attempts",
      );
      const last = items.at(-1);
      return { items: items.map(queryOut), next_cursor: items.length === q.limit && last ? encodeCursor(last.id) : null, total };
    },

    list_run_snapshots: async (request): Promise<z.infer<typeof SnapshotItem>[]> => {
      const { run_id: runId } = request.params as RunParams;
      await loadRun(ctx, runId);
      return (await listSnapshots(ctx.db, runId)).map((s) => ({
        seq: s.seq,
        trigger: s.trigger as z.infer<typeof SnapshotItem>["trigger"],
        request_id: s.requestId,
        is_final: s.isFinal,
        created_at: iso(s.createdAt),
        counts: s.counts,
      }));
    },
  };
}
