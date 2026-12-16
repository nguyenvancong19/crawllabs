/**
 * W1 discover for SERP sources (SAD 04 §4.3, plan §5.3). DataForSEO standard mode is billed on
 * POST, so the job records `phase: submitting` BEFORE posting and the task id right after: a worker
 * that dies mid-POST never posts twice. The retry looks for the task by tag in `tasks_ready` (which
 * lists finished tasks only), waiting while it may still be processing; after
 * `AMBIGUOUS_AFTER_S` without it the query stops as AMBIGUOUS_SUBMIT for an operator. The budget
 * reservation stays in the checkpoint until it is settled, so a crash never leaves a charge
 * unrecorded. Results become `raw_hit`s and `fetch@<egress>` jobs.
 */
import { readSerpLimits, relevanceTermsFor, SERP_SOURCES, serpReuseDays, sourceSerpDepth, serpDepth, serpDropReason, type SerpLimits, b2bShopUrl, bucketOf, normalizeUrl, siteOf, urlSha256, type RelevanceTerms, type SerpSource, type SerpSourceConfig, type WebsiteConfig } from "@sourcinghub/core";
import {
  findSerpCache,
  saveSerpCache,
  type SerpCacheKey,
  hasRunEvent,
  skipUnsentQueries,
  addJob,
  reserveSerpSlots, rawSerpAllowance, upsertSerpHit,
  appendRunEvent,
  commitBudget,
  deferQuery,
  failOpenQueries,
  finishQueryAttempt,
  getQueryLog,
  getRun,
  markQueryRunning,
  patchCheckpoint,
  recordOutcome,
  releaseBudget,
  settleReservation,
  reserveBudget,
  upsertHit,
  type QueryLogRecord,
} from "@sourcinghub/db";
import { DataForSeoError, engineOf, type DataForSeoClient, type SerpItem, type SerpTaskParams } from "@sourcinghub/sources";
import type { JobHelpers } from "graphile-worker";
import { z } from "zod";

import type { WorkerDeps } from "../deps.ts";
import { gate, reschedule } from "../guard.ts";
import { requestRecompute } from "../pipeline.ts";
import type { RunConfig } from "../run-config.ts";
import { fetchTask, TASKS } from "./names.ts";

export const discoverPayload = z.object({ queryLogId: z.int().positive() });

const TERMINAL = new Set(["ok", "error", "blocked", "skipped"]);
const checkpointSchema = z
  .object({
    phase: z.enum(["submitting", "waiting"]).nullish(),
    task_id: z.string().nullish(),
    reservation_id: z.number().nullish(),
    submitted_at: z.string().nullish(),
  })
  .loose();
/** DataForSEO tasks normally finish within minutes; past this a lost POST most likely never happened. */
const AMBIGUOUS_AFTER_S = 3 * 3_600;

interface BudgetRefusal {
  readonly scope: "run" | "month";
  readonly usedUsd: number;
  readonly limitUsd: number;
}
type Fetched =
  | { readonly kind: "items"; readonly items: readonly SerpItem[] }
  | { readonly kind: "wait"; readonly seconds: number }
  | { readonly kind: "stop"; readonly status: "skipped" | "blocked"; readonly reason: string; readonly budget?: BudgetRefusal };

function taskParams(ql: QueryLogRecord, cfg: SerpSourceConfig): SerpTaskParams {
  // Reconcile paid tasks submitted by the previous backfill version without posting again.
  const round = typeof ql.checkpoint?.search_round === "number" ? ql.checkpoint.search_round : 0;
  const suffix = ["", " 供应商 公司", " 生产厂家 批发 联系方式", " 经销商 官网", " 制造商 产品"][round] ?? "";
  const text = ql.queryText + suffix;
  const keyword = cfg.site_filter ? `${text} site:${cfg.site_filter}` : text;
  return { keyword, locationCode: cfg.location_code, languageCode: cfg.language, depth: cfg.depth, tag: `run:${ql.runId}:ql:${ql.id}${round ? `:r${round}` : ""}` };
}

function cacheKey(ql: QueryLogRecord, source: SerpSource, cfg: SerpSourceConfig): SerpCacheKey {
  return { source, locationCode: cfg.location_code, languageCode: cfg.language, depth: cfg.depth, keyword: taskParams(ql, cfg).keyword };
}

function estimatedCost(cfg: SerpSourceConfig): number {
  return cfg.est_cost_usd * Math.ceil(serpDepth(cfg.depth, cfg.mode) / 10);
}

/**
 * The SERP budget is shared by the run's search sources (on_exceed: skip_source): the first query it
 * refuses skips every query not sent yet, and the run is told once — not once per remaining query.
 */
async function stopForBudget(deps: WorkerDeps, runId: number, budget: BudgetRefusal): Promise<string> {
  const usd = (n: number) => `$${n.toFixed(2)}`;
  const detail = `Đã dùng hết ngân sách tìm kiếm ${budget.scope === "run" ? "của lần chạy" : "của tháng"} (${usd(budget.usedUsd)} / ${usd(budget.limitUsd)}). Truy vấn chưa gửi được bỏ qua; kết quả đã có vẫn được xử lý.`;
  await skipUnsentQueries(deps.db, runId, SERP_SOURCES, "BUDGET_EXCEEDED", detail);
  if (!(await hasRunEvent(deps.db, runId, "budget.exceeded"))) await appendRunEvent(deps.db, runId, { type: "budget.exceeded", scope: budget.scope, service: "serp", used_usd: budget.usedUsd, limit_usd: budget.limitUsd });
  await addJob(deps.db, TASKS.runProgress, { runId }, { jobKey: `progress:${runId}`, jobKeyMode: "preserve_run_at" });
  return detail;
}

async function reserve(deps: WorkerDeps, ql: QueryLogRecord, source: SerpSource, cfg: SerpSourceConfig, config: RunConfig) {
  return reserveBudget(
    deps.db,
    { runId: ql.runId, service: `serp:dataforseo:${source}`, estimatedUsd: estimatedCost(cfg), units: 1, unitKind: "task" },
    { perRunUsd: config.budget.per_run.serp, perMonthUsd: config.budget.per_month.serp, warnRatio: config.budget.warn_ratio },
  );
}

async function fetchSerp(deps: WorkerDeps, client: DataForSeoClient, ql: QueryLogRecord, source: SerpSource, cfg: SerpSourceConfig, config: RunConfig): Promise<Fetched> {
  const engine = engineOf(source);
  const params = taskParams(ql, cfg);

  if (cfg.mode === "live") {
    const reservation = await reserve(deps, ql, source, cfg, config);
    if (!reservation.ok) return { kind: "stop", status: "skipped", reason: "BUDGET_EXCEEDED", budget: reservation };
    try {
      const { items, costUsd } = await client.live(engine, params);
      await commitBudget(deps.db, reservation.reservationId, costUsd, 1);
      return { kind: "items", items };
    } catch (error) {
      // A network failure may come after DataForSEO billed the call: count the estimate as spent.
      if (error instanceof DataForSeoError && error.code === 0) await settleReservation(deps.db, reservation.reservationId, 1);
      else await releaseBudget(deps.db, reservation.reservationId);
      throw error;
    }
  }

  const checkpoint = checkpointSchema.parse(ql.checkpoint ?? {});
  let taskId = checkpoint.task_id ?? undefined;
  if (!taskId && checkpoint.phase === "submitting") {
    // The previous attempt died between POST and saving the id: find the task, never post again.
    taskId = (await client.findReadyTask(engine, params.tag)) ?? undefined;
    if (!taskId) {
      const age = checkpoint.submitted_at ? (Date.now() - Date.parse(checkpoint.submitted_at)) / 1_000 : Infinity;
      if (age < AMBIGUOUS_AFTER_S) return { kind: "wait", seconds: Math.max(cfg.poll_after_s, 60) };
      if (checkpoint.reservation_id) {
        // The POST may have been billed: count the estimate as spent rather than holding the reservation.
        await settleReservation(deps.db, checkpoint.reservation_id, 1);
        await patchCheckpoint(deps.db, ql.id, { reservation_id: null });
      }
      return { kind: "stop", status: "blocked", reason: "AMBIGUOUS_SUBMIT" };
    }
    await patchCheckpoint(deps.db, ql.id, { phase: "waiting", task_id: taskId });
  }
  if (checkpoint.reservation_id && taskId) {
    // Posted before a crash but never settled: charge what was reserved (a no-op if it was settled).
    await settleReservation(deps.db, checkpoint.reservation_id, 1);
    await patchCheckpoint(deps.db, ql.id, { reservation_id: null });
  }
  if (!taskId) {
    const reservation = await reserve(deps, ql, source, cfg, config);
    if (!reservation.ok) return { kind: "stop", status: "skipped", reason: "BUDGET_EXCEEDED", budget: reservation };
    await patchCheckpoint(deps.db, ql.id, { phase: "submitting", reservation_id: reservation.reservationId, submitted_at: new Date().toISOString() });
    try {
      const posted = await client.postTask(engine, params);
      taskId = posted.taskId;
      await patchCheckpoint(deps.db, ql.id, { phase: "waiting", task_id: taskId });
      await commitBudget(deps.db, reservation.reservationId, posted.costUsd, 1);
      await patchCheckpoint(deps.db, ql.id, { reservation_id: null });
    } catch (error) {
      // A DataForSEO answer (bad credentials, no funds…) means nothing was created: safe to clear.
      // A network failure is ambiguous: keep `submitting` so the retry reconciles via tasks_ready.
      if (error instanceof DataForSeoError && error.code !== 0) {
        await releaseBudget(deps.db, reservation.reservationId);
        await patchCheckpoint(deps.db, ql.id, { phase: null, reservation_id: null });
      }
      throw error;
    }
  }
  const result = await client.getTask(engine, taskId);
  return result.status === "pending" ? { kind: "wait", seconds: cfg.poll_after_s } : { kind: "items", items: result.items };
}

function keepItem(item: SerpItem, cfg: SerpSourceConfig): boolean {
  return item.type === "organic" || (!cfg.exclude_ads && item.type === "paid");
}

async function storeHits(deps: WorkerDeps, ql: QueryLogRecord, items: readonly SerpItem[], website: WebsiteConfig, cfg: SerpSourceConfig, limits: SerpLimits | null, terms: RelevanceTerms): Promise<number> {
  const excluded = new Set(website.exclude_domains);
  return deps.db.transaction().execute(async (tx) => {
    let kept = 0, created = 0, duplicates = 0, overflow = 0;
    const excludedCounts: Record<string, number> = {};
    const exclude = (reason: string) => { excludedCounts[reason] = (excludedCounts[reason] ?? 0) + 1; };
    let selected = items;
    let newCapacity = Infinity;
    if (limits) {
      const allowance = await rawSerpAllowance(tx, ql.runId, ql.id, limits);
      if (allowance.previous.raw_serp_done) return allowance.previous.raw_serp_kept ?? 0;
      if (limits.quota_basis === "unique") newCapacity = allowance.count;
      else selected = items.slice(0, allowance.count); // Compatibility for already-frozen raw quotas.
    }
    for (const item of selected) {
      if (!keepItem(item, cfg)) { exclude(item.type === "paid" ? "ads" : "other_serp_block"); continue; }
      let url: string;
      try {
        url = normalizeUrl(item.url, website.strip_query_params.length > 0 ? website.strip_query_params : undefined);
      } catch {
        exclude("invalid_url"); continue;
      }
      // 爱采购 results lead to a shop (product pages and redirects are reduced to it).
      const shop = b2bShopUrl(url);
      if (shop) url = shop;
      else if (ql.source === "baidu_b2b") { exclude("outside_b2b"); continue; }
      const site = siteOf(url);
      const baiduLink = site === "baidu.com" && new URL(url).pathname === "/link";
      if (excluded.has(site) && !baiduLink && !shop) { exclude("excluded_domain"); continue; }
      // Never leads (gambling, apps/games, big tech, jobs, flower shops, no brand mentioned): not fetched.
      const dropped = serpDropReason({ host: new URL(url).hostname, title: item.title, snippet: item.description }, website.serp_filter, terms, !!cfg.site_filter || !!shop);
      if (dropped) { exclude(dropped); continue; }
      kept++;
      const input = { source: ql.source, url, urlSha256: urlSha256(url), title: item.title, snippet: item.description, rank: item.rankAbsolute };
      const hit = limits ? await upsertSerpHit(tx, ql.runId, input, ql.id, created < newCapacity)
        : await upsertHit(tx, ql.runId, input, ql.id);
      if (!hit) { overflow++; continue; }
      if (!hit.created) duplicates++;
      if (hit.created) {
        created++;
        await addJob(tx, fetchTask(website.egress), { rawHitId: hit.id }, {
          jobKey: `fetch:${hit.id}`,
          queueName: `dom:${site}`,
          maxAttempts: website.retry.max_attempts,
        });
      }
    }
    if (limits) await patchCheckpoint(tx, ql.id, {
      raw_serp_done: true, raw_serp_slots: 0, raw_serp_count: selected.length,
      raw_serp_received: items.length, raw_serp_kept: created, raw_serp_duplicates: duplicates,
      raw_serp_excluded: selected.length - created - duplicates - overflow,
      raw_serp_overflow: overflow,
      raw_serp_exclusion_counts: excludedCounts,
      raw_serp_urls: selected.map(item => ({ url: item.url, type: item.type, rank: item.rankAbsolute })),
    });
    else await patchCheckpoint(tx, ql.id, { raw_serp_exclusion_counts: excludedCounts });
    await addJob(tx, TASKS.runProgress, { runId: ql.runId }, { jobKey: `progress:${ql.runId}`, jobKeyMode: "preserve_run_at" });
    return limits ? created : kept;
  });
}

export function discover(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers): Promise<void> => {
    const { queryLogId } = discoverPayload.parse(raw);
    const ql = await getQueryLog(deps.db, queryLogId);
    if (!ql || TERMINAL.has(ql.status)) return;
    try {
      await discoverOne(deps, ql, helpers);
    } catch (error) {
      if (helpers.job.attempts < helpers.job.max_attempts) throw error;
      await finishQueryAttempt(deps.db, queryLogId, {
        status: "error",
        attempt: "error",
        reasonCode: "PROVIDER_ERROR",
        reasonDetail: (error as Error).message.slice(0, 500),
        startedAt: new Date(),
      });
    }
    const after = await getQueryLog(deps.db, queryLogId);
    if (after && TERMINAL.has(after.status)) await requestRecompute(deps.db, ql.runId);
  };
}

async function discoverOne(deps: WorkerDeps, ql: QueryLogRecord, helpers: JobHelpers): Promise<void> {
  const queryLogId = ql.id;
  const run = await getRun(deps.db, ql.runId);
  const startedAt = new Date();
  const finish = (outcome: Omit<Parameters<typeof finishQueryAttempt>[2], "startedAt">) =>
    finishQueryAttempt(deps.db, queryLogId, { ...outcome, startedAt });

  if (!run || run.status === "cancelled") return finish({ status: "skipped", attempt: "skipped", reasonCode: "CANCELLED" });
  // A previous worker has already collected these URLs. Finish discovery; fetch jobs continue.
  if (ql.checkpoint?.phase === "validating") {
    const count = await deps.db.selectFrom("raw_hit_query").select(eb => eb.fn.countAll<string>().as("n")).where("query_log_id", "=", String(ql.id)).executeTakeFirstOrThrow();
    return finish({ status: "ok", attempt: "ok", resultCount: Number(count.n), reasonDetail: "Đã chuyển về thu thập longlist rộng; các URL đã lưu tiếp tục được xử lý." });
  }

  const config = await deps.configs.get(run);
  const source = ql.source as SerpSource;
  const baseCfg = config.sources[source];
  let cfg = baseCfg;
  if (!cfg?.enabled) return finish({ status: "skipped", attempt: "skipped", reasonDetail: "source disabled" });
  const limits = ["baidu", "bing_cn"].includes(source) ? readSerpLimits(run.criteria ?? {}) : null;
  if (limits) {
    const allocation = await reserveSerpSlots(deps.db, run.id, ql.id, limits, sourceSerpDepth(limits, source, cfg.mode));
    if (allocation.status === "done") return finish({ status: "ok", attempt: "ok", resultCount: allocation.kept, reasonDetail: "Đã lưu kết quả SERP trước khi worker khởi động lại; không gọi tìm kiếm lại." });
    if (allocation.status === "full") return finish({ status: "skipped", attempt: "skipped", reasonCode: "URL_QUOTA_REACHED", reasonDetail: limits.quota_basis === "unique"
      ? `Đã đủ mục tiêu ${limits.max_raw_urls} URL mới sau gộp trùng và loại trước crawl. Không cần gọi truy vấn này; URL đã lưu vẫn được xử lý.`
      : `Đã đạt giới hạn ${limits.max_raw_urls} URL thô Bing/Baidu của lần chạy, trước khi lọc.` });
    if (allocation.status === "wait") {
      await reschedule(deps.db, TASKS.discover, { queryLogId }, 15, { priority: -5 });
      return deferQuery(deps.db, queryLogId, { delayS: 15, reasonDetail: "Chờ các truy vấn đang chạy trả kết quả để phân bổ phần hạn mức URL còn lại; URL trùng không chiếm chỗ ở chế độ URL mới." });
    }
    const depth = serpDepth(allocation.slots, cfg.mode);
    cfg = { ...cfg, depth };
  }


  const store = (items: readonly SerpItem[], note = "") => storeAndFinish(deps, { ql, run, config, cfg, limits, items, note }, finish, helpers);
  const reuseDays = serpReuseDays(config.sources, run.criteria ?? {});
  // A query already posted (or being posted) is reconciled with DataForSEO, never answered from the cache.
  if (reuseDays > 0 && !ql.checkpoint?.task_id && !ql.checkpoint?.phase) {
    const cached = await findSerpCache<SerpItem>(deps.db, cacheKey(ql, source, cfg), reuseDays);
    if (cached) {
      await markQueryRunning(deps.db, queryLogId, null);
      await patchCheckpoint(deps.db, ql.id, { serp_cache_id: cached.id, serp_cache_fetched_at: cached.fetchedAt.toISOString(), serp_cache_saved_usd: cached.costUsd });
      const day = cached.fetchedAt.toISOString().slice(0, 10).split("-").reverse().join("/");
      return store(cached.items, `Dùng lại kết quả tìm ngày ${day}, không tốn phí. `);
    }
  }

  const circuit = { key: `src:${source}`, policy: { failureThreshold: cfg.circuit.failure_threshold, cooldownS: cfg.circuit.cooldown_s, maxCooldownS: 7_200 } };
  // A recovery poll (task already posted) is free and need not take a rate token.
  const posted = !!(ql.checkpoint as { task_id?: string } | null)?.task_id;
  const passage = await gate(deps, circuit, posted ? [] : [{ key: `src:${source}`, cost: 1, ...bucketOf(cfg.rate) }]);
  if (!passage.ok) {
    await reschedule(deps.db, TASKS.discover, { queryLogId }, passage.waitS, { priority: -5 });
    return deferQuery(deps.db, queryLogId, { reasonDetail: "Đang chờ giới hạn tốc độ hoặc nguồn phục hồi", reasonCode: passage.reason, delayS: passage.waitS });
  }

  await markQueryRunning(deps.db, queryLogId, null);
  let fetched: Fetched;
  try {
    fetched = await fetchSerp(deps, await deps.dataForSeo(), ql, source, cfg, config);
  } catch (error) {
    if (error instanceof DataForSeoError && error.accountProblem) {
      // Not the source's health: the account is unusable for every query, so stop them all now with
      // the fix in plain words instead of retrying and tripping the circuit breaker.
      const hint = error.operatorHint;
      await finish({ status: "error", attempt: "error", reasonCode: "PROVIDER_ERROR", reasonDetail: hint });
      const closed = await failOpenQueries(deps.db, ql.runId, source, hint);
      await appendRunEvent(deps.db, ql.runId, { type: "source.degraded", key: `src:${source}`, state: "open", reason: hint });
      await addJob(deps.db, TASKS.runProgress, { runId: ql.runId }, { jobKey: `progress:${ql.runId}`, jobKeyMode: "preserve_run_at" });
      helpers.logger.error(`run ${ql.runId}: ${source} stopped (${error.message}); ${closed} other queries closed`);
      return;
    }
    const reason = error instanceof Error ? error.message : String(error);
    await recordOutcome(deps.db, circuit.key, { ok: false, reason: "PROVIDER_ERROR" }, circuit.policy);
    const retryable = !(error instanceof DataForSeoError) || error.retryable;
    if (retryable && helpers.job.attempts < helpers.job.max_attempts) throw error;
    await finish({ status: "error", attempt: "error", reasonCode: "PROVIDER_ERROR", reasonDetail: reason });
    return;
  }

  if (fetched.kind === "wait") {
    await reschedule(deps.db, TASKS.discover, { queryLogId }, fetched.seconds, { priority: -5 });
    return deferQuery(deps.db, queryLogId, { reasonDetail: "Nhà cung cấp tìm kiếm đang xử lý truy vấn", delayS: fetched.seconds });
  }
  if (fetched.kind === "stop") {
    if (fetched.budget) {
      const reasonDetail = await stopForBudget(deps, ql.runId, fetched.budget);
      return finish({ status: "skipped", attempt: "skipped", reasonCode: fetched.reason, reasonDetail });
    }
    return finish({ status: fetched.status, attempt: fetched.status, reasonCode: fetched.reason });
  }

  await recordOutcome(deps.db, circuit.key, { ok: true }, circuit.policy);
  try {
    await saveSerpCache(deps.db, cacheKey(ql, source, cfg), fetched.items, estimatedCost(cfg), ql.id);
  } catch (error) {
    // The answer is paid for: a lost cache row only means a later run pays again, never this query failing.
    helpers.logger.warn(`query ${queryLogId}: SERP cache not saved (${(error as Error).message})`);
  }
  return store(fetched.items);
}

interface Answer {
  readonly ql: QueryLogRecord;
  readonly run: NonNullable<Awaited<ReturnType<typeof getRun>>>;
  readonly config: RunConfig;
  readonly cfg: SerpSourceConfig;
  readonly limits: SerpLimits | null;
  readonly items: readonly SerpItem[];
  /** Prefix of the reason shown in the query log (where the answer came from). */
  readonly note: string;
}

async function storeAndFinish(
  deps: WorkerDeps, { ql, run, config, cfg, limits, items, note }: Answer,
  finish: (outcome: Omit<Parameters<typeof finishQueryAttempt>[2], "startedAt">) => Promise<void>, helpers: JobHelpers,
): Promise<void> {
  const terms = relevanceTermsFor(config.keywords, { brandKeys: run.brandKeys, cityKey: run.cityKey, supplierTypes: run.supplierTypes }, ql.origin);
  const kept = await storeHits(deps, ql, items, config.sources.website, cfg, limits, terms);
  const stats = limits ? (await getQueryLog(deps.db, ql.id))?.checkpoint : null;
  const detail = stats
    ? `SERP trả ${stats.raw_serp_received} URL; kiểm tra ${stats.raw_serp_count}; URL mới ${stats.raw_serp_kept}; trùng ${stats.raw_serp_duplicates}; loại trước crawl ${stats.raw_serp_excluded}; vượt mục tiêu ${stats.raw_serp_overflow ?? 0}. Độ sâu yêu cầu ${cfg.depth}.`
    : "";
  await finish({ status: "ok", attempt: "ok", resultCount: kept, ...((note || detail) && { reasonDetail: `${note}${detail}`.trim() }) });
  helpers.logger.info(`query ${ql.id} (${ql.source}): ${items.length} results, ${kept} kept${note ? " (cache)" : ""}`);
}
