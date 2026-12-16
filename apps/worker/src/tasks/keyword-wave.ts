/**
 * W0 keyword wave (SAD 04 §4.3, 05 §5.1): plan the run's queries (templates, extras, optional LLM
 * variants), freeze them in `query_log`, mark the run running and fan out one `discover` job per
 * search query. 1688 queries use the registered browser-host profile worker.
 */
import { APIFY_SOURCES, apifyOptions, limitNexscopeQueries, keywordSetSha256, runQueryPacks, readSerpLimits, keywordVariantsConfig, llmConfigIssues, planQueries, querySha256, requireTargetCity, SERP_SOURCES, type RunTargets } from "@sourcinghub/core";
import { failRun, excelBatchMustWait, addJob, getRun, insertQueries, skipQueries, startRun, type RunRecord } from "@sourcinghub/db";
import type { JobHelpers } from "graphile-worker";
import { z } from "zod";

import type { WorkerDeps } from "../deps.ts";
import { reschedule } from "../guard.ts";
import { requestRecompute } from "../pipeline.ts";
import type { RunConfig } from "../run-config.ts";
import { TASKS } from "./names.ts";

export const keywordWavePayload = z.object({ runId: z.int().positive() });

const variantsSchema = z.object({ queries: z.array(z.string()).max(30) });
const KNOWN_SOURCES = new Set<string>([...SERP_SOURCES, "alibaba1688", ...APIFY_SOURCES]);

function targetsOf(run: RunRecord): RunTargets {
  return { brandKeys: run.brandKeys, cityKey: run.cityKey, supplierTypes: run.supplierTypes };
}

/** LLM variants when enabled and configured; returns `retryAfterS` when the provider is rate-limited. */
async function llmVariants(deps: WorkerDeps, run: RunRecord, config: RunConfig, helpers: JobHelpers): Promise<string[] | { retryAfterS: number }> {
  if (!config.keywords.llm_variants.enabled || !deps.llm || !config.llm.tasks.keyword_variants) return [];
  const issues = llmConfigIssues({ ...config.llm, tasks: { keyword_variants: config.llm.tasks.keyword_variants } });
  if (issues.length > 0) {
    helpers.logger.warn(`keyword_variants skipped, llm config incomplete: ${issues.join("; ")}`);
    return [];
  }
  const vocabulary = {
    brands: run.brandKeys.map((key) => config.keywords.brands[key]),
    city: requireTargetCity(config.keywords, run.cityKey),
    supplier_types: run.supplierTypes.map((key) => config.keywords.supplier_types[key]),
    keywords: run.extraKeywords,
    max: config.keywords.llm_variants.max,
  };
  const result = await deps.llm(keywordVariantsConfig(config.llm), config.budget).run({
    task: "keyword_variants",
    input: JSON.stringify(vocabulary),
    schema: variantsSchema,
    schemaVersion: "2",
    runId: run.id,
  });
  if (result.status === "deferred") return { retryAfterS: result.retryAfterS };
  if (result.status !== "ok") {
    helpers.logger.warn(`keyword_variants failed (${result.status}); continuing with templates only`);
    return [];
  }
  return result.output.queries;
}

export function keywordWave(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers): Promise<void> => {
    const { runId } = keywordWavePayload.parse(raw);
    try {
      let run = await getRun(deps.db, runId);
      if (!run || run.status !== "queued") return;
      if (run.criteria?.excel_batch && await excelBatchMustWait(deps.db, runId)) {
        await reschedule(deps.db, TASKS.keywordWave, { runId }, 30, { queueName: `run:${runId}`, maxAttempts: 5, priority: -10 });
        return;
      }
      // Upgrade not-yet-started rows from existing Excel batches without replaying old searches.
      const limits = readSerpLimits(run.criteria ?? {});
      if (limits && !limits.quota_basis) {
        const criteria = { ...run.criteria, serp_limits: { ...limits, quota_basis: "unique", allocation: limits.allocation ?? "balanced" } };
        await deps.db.updateTable("run").set({ criteria }).where("id", "=", String(runId)).where("status", "=", "queued").execute();
        run = { ...run, criteria };
      }
      const config = await deps.configs.get(run);

      const variants = run.sources.some(s => !(APIFY_SOURCES as readonly string[]).includes(s)) ? await llmVariants(deps, run, config, helpers) : [];
      if (!Array.isArray(variants)) {
        await reschedule(deps.db, TASKS.keywordWave, { runId }, variants.retryAfterS, { queueName: `run:${runId}`, priority: -10 });
        return;
      }

      const sources = run.sources.filter((source) => KNOWN_SOURCES.has(source));
      const queryLimit = z.int().min(1).max(500).safeParse(run.criteria?.max_queries_per_source);
      const chosenPacks = z.array(z.string()).safeParse(run.criteria?.query_packs);
      const queryPacks = runQueryPacks(config.keywords, run.cityKey, chosenPacks.success ? chosenPacks.data : undefined);
      let planned = limitNexscopeQueries(planQueries({ queryPacks, interleaveSources: !!readSerpLimits(run.criteria ?? {}), unlimitedSerpQueries: run.criteria?.unlimited_serp_queries === true, maxQueriesPerSource: queryLimit.success ? queryLimit.data : undefined, keywords: config.keywords, targets: targetsOf(run), sources, extraKeywords: run.extraKeywords, llmVariants: variants }), run.criteria ?? {});
      const apify = apifyOptions(run.criteria ?? {});
      planned = planned.filter(q => !(APIFY_SOURCES as readonly string[]).includes(q.source));
      for (const source of sources.filter(s => (APIFY_SOURCES as readonly string[]).includes(s))) {
        const inputs = source === "apify_1688_wholesale" ? apify.product_urls : run.extraKeywords.length ? run.extraKeywords : run.brandKeys.map(k => (source === "apify_alibaba" ? config.keywords.brands[k]?.name_en : config.keywords.brands[k]?.name_cn) ?? k);
        for (const text of [...new Set(inputs)].slice(0, apify.max_queries)) planned.push({ source, text, origin: "extra" });
      }
      await deps.db.transaction().execute(async (tx) => {
        if (!(await startRun(tx, runId, keywordSetSha256(planned)))) return;
        const created = await insertQueries(
          tx,
          runId,
          planned.map((q) => ({ source: q.source, text: q.text, textSha256: querySha256(q.text), origin: q.origin })),
        );
        const unsupported: number[] = [];
        for (const query of created) {
          if ((APIFY_SOURCES as readonly string[]).includes(query.source)) {
            await addJob(tx, TASKS.discoverApify, { queryLogId: query.id }, { jobKey: `apify:${query.id}`, queueName: "apify", maxAttempts: 5 }); continue;
          }
          const serp = (SERP_SOURCES as readonly string[]).includes(query.source);
          if (query.source === "alibaba1688") {
            await addJob(tx, TASKS.discover1688, { queryLogId: query.id }, { jobKey: `discover1688:${query.id}`, maxAttempts: 5 });
            continue;
          }
          if (!serp) { unsupported.push(query.id); continue; }
          if (!config.sources[query.source as (typeof SERP_SOURCES)[number]].enabled) continue;
          await addJob(tx, TASKS.discover, { queryLogId: query.id }, { jobKey: `discover:${query.id}`, maxAttempts: 5, priority: -5 });
        }
        await skipQueries(tx, unsupported, "Nguồn này chưa có worker trên hệ thống");
        await addJob(tx, TASKS.runProgress, { runId }, { jobKey: `progress:${runId}`, jobKeyMode: "preserve_run_at" });
        // Recompute also closes empty query sets.
        await requestRecompute(tx, runId);
      });
      helpers.logger.info(`run ${runId}: ${planned.length} queries planned`);
    } catch (error) {
      if (helpers.job.attempts >= helpers.job.max_attempts) await failRun(deps.db, runId, "Không khởi tạo được bộ truy vấn sau các lần thử lại. Xem log worker để xử lý.");
      throw error;
    }
  };
}
