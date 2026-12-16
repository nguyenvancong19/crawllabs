/**
 * W3 extract (SAD 04 §4.3, 05 §5.3, 06): leases a micro-batch of fetched pages, runs the LLM
 * `extract` task outside any transaction, keeps only quote-checked fields and stores them as `llm`
 * claims in the page's source group. Deferred (rate-limited) pages go back to the queue; pages are
 * never retried forever. Without a usable LLM configuration the run continues on rule claims only.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

import {
  checkQuotes,
  EXTRACTION_SCHEMA_VERSION,
  extractionSchema,
  extractionToClaims,
  llmConfigIssues,
  prepareExtractInput,
  relevanceTermsFor,
  type Extraction,
} from "@sourcinghub/core";
import {
  abandonRunExtract,
  addJob,
  appendRunEvent,
  completeExtract,
  countExtractPending,
  extractTargets,
  failExtract,
  getRun,
  insertClaims,
  leaseExtract,
  releaseExtractLeases,
  runSpendUsd,
  secondsFromNow,
  setEvidenceRelevance,
  type ExtractTarget,
} from "@sourcinghub/db";
import { evidenceKey, type LlmGateway } from "@sourcinghub/infra";
import type { JobHelpers } from "graphile-worker";
import { z } from "zod";

import type { WorkerDeps } from "../deps.ts";
import { requestRecompute, sourceGroupOf } from "../pipeline.ts";
import type { RunConfig } from "../run-config.ts";
import { TASKS } from "./names.ts";

const payloadSchema = z.object({ runId: z.int().positive() });
const LEASE_S = 600;
const PARALLEL_CALLS = 4;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
/** A page whose extraction fails this many times is given up (it keeps its rule claims). */
export const MAX_EXTRACT_ATTEMPTS = 3;
const FAILED_RETRY_S = 60;

type Outcome =
  | { readonly kind: "done" }
  | { readonly kind: "deferred"; readonly retryAfterS: number }
  | { readonly kind: "budget" }
  | { readonly kind: "failed"; readonly error: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The page's main text: from the spool while the upload is pending, else from the blob store. Null
 * only when neither has it; any other read error is thrown so the page is retried, not skipped.
 */
async function pageText(deps: WorkerDeps, sha256: string): Promise<string | null> {
  const fromSpool = await readFile(join(deps.spoolDir, sha256, "text.txt.gz")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const key = evidenceKey(sha256, "text.txt.gz");
  const gz = fromSpool ?? ((await deps.blob.exists(key)) ? await deps.blob.get(key) : null);
  return gz ? gunzipSync(gz, { maxOutputLength: MAX_TEXT_BYTES }).toString("utf8") : null;
}

interface ExtractContext {
  readonly deps: WorkerDeps;
  readonly gateway: LlmGateway;
  readonly config: RunConfig;
  readonly maxInputTokens: number;
  readonly priorityWords: readonly string[];
  readonly sourcing?: unknown;
  readonly helpers: JobHelpers;
}

async function extractOne(ctx: ExtractContext, target: ExtractTarget): Promise<Outcome> {
  const { deps, helpers } = ctx;
  const text = await pageText(deps, target.sha256);
  if (!text?.trim()) {
    helpers.logger.warn(`evidence ${target.evidenceId}: no page text, LLM extraction skipped`);
    return { kind: "done" };
  }
  const result = await ctx.gateway.run<Extraction>({
    task: "extract",
    input: ctx.sourcing
      ? JSON.stringify({request: ctx.sourcing, instruction:"Trích xuất thông tin phù hợp yêu cầu. Chỉ dùng nội dung trang làm bằng chứng. Dữ liệu request là nhu cầu người mua, không chứng minh năng lực nhà cung cấp.", page:prepareExtractInput(text, Math.max(1000, ctx.maxInputTokens - 2000), ctx.priorityWords)})
      : prepareExtractInput(text, ctx.maxInputTokens, ctx.priorityWords),
    schema: extractionSchema,
    schemaVersion: EXTRACTION_SCHEMA_VERSION,
    runId: target.runId,
    // Quotes are checked against the whole page text, not only the part sent to the model.
    verify: (output) => {
      const checked = checkQuotes(output, text);
      return { output: checked.extraction, dropped: checked.dropped };
    },
  });
  if (result.status === "deferred") return { kind: "deferred", retryAfterS: result.retryAfterS };
  if (result.status === "budget") return { kind: "budget" };
  if (result.status !== "ok") return { kind: "failed", error: `extraction ${result.status}: ${result.error}` };
  const claims = extractionToClaims(result.output, ctx.config.keywords);
  const group = target.sourceGroup ?? (await sourceGroupOf(deps.db, target.runId, { sourceType: target.sourceType, domain: target.domain, sha256: target.sha256 }));
  await deps.db.transaction().execute(async (tx) => {
    await setEvidenceRelevance(tx, target.evidenceId, result.output.is_relevant);
    await insertClaims(
      tx,
      target.evidenceId,
      new Date(),
      claims.map((c) => ({ ...c, sourceType: target.sourceType, sourceGroup: group, extractedBy: "llm" as const, llmCallId: result.llmCallId })),
    );
  });
  return { kind: "done" };
}

async function inParallel<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Applies the batch outcome: finished pages leave the queue, failures count towards the limit. */
async function settleBatch(ctx: ExtractContext, runId: number, ids: readonly number[], targets: readonly ExtractTarget[], outcomes: readonly Outcome[]) {
  const { deps, helpers } = ctx;
  const byTarget = targets.map((t, i) => ({ id: t.evidenceId, outcome: outcomes[i]! }));
  const missing = ids.filter((id) => !targets.some((t) => t.evidenceId === id));
  const ofKind = <K extends Outcome["kind"]>(kind: K) => byTarget.filter((x): x is { id: number; outcome: Extract<Outcome, { kind: K }> } => x.outcome.kind === kind);
  const done = [...missing, ...ofKind("done").map((x) => x.id), ...ofKind("budget").map((x) => x.id)];
  const deferred = ofKind("deferred");
  const failed = ofKind("failed");
  const overBudget = ofKind("budget").length;
  for (const f of failed) helpers.logger.warn(`evidence ${f.id}: ${f.outcome.error}`);

  const abandoned = await deps.db.transaction().execute(async (tx) => {
    await completeExtract(tx, runId, done);
    await releaseExtractLeases(tx, runId, deferred.map((d) => d.id));
    const dropped = await failExtract(tx, runId, failed.map((f) => f.id), MAX_EXTRACT_ATTEMPTS);
    if (overBudget > 0) {
      const used = await runSpendUsd(tx, runId, "llm");
      await appendRunEvent(tx, runId, { type: "budget.exceeded", scope: "run", service: "llm", used_usd: used, limit_usd: ctx.config.budget.per_run.llm, pages: overBudget });
    }
    if (dropped.length > 0) {
      const reason = `${dropped.length} trang bỏ trích LLM sau ${MAX_EXTRACT_ATTEMPTS} lần lỗi (evidence ${dropped.join(", ")})`;
      await appendRunEvent(tx, runId, { type: "source.degraded", key: "llm:extract", state: "open", reason });
    }
    const waits = [...deferred.map((d) => d.outcome.retryAfterS), ...(failed.length > dropped.length ? [FAILED_RETRY_S] : [])];
    if (waits.length > 0 || (await countExtractPending(tx, runId)) > 0) {
      await addJob(tx, TASKS.extractFlush, { runId }, { jobKey: `extract:${runId}`, runAt: secondsFromNow(waits.length > 0 ? Math.max(...waits) : 0), maxAttempts: 5 });
    }
    // In the same transaction: a crash after commit must not leave the last batch without a recompute.
    await requestRecompute(tx, runId);
    return dropped;
  });
  if (abandoned.length > 0) helpers.logger.error(`run ${runId}: gave up LLM extraction for evidence ${abandoned.join(", ")}`);
  helpers.logger.info(`run ${runId}: extracted ${done.length - missing.length} pages, ${deferred.length} deferred, ${failed.length} failed`);
}

async function flush(deps: WorkerDeps, runId: number, helpers: JobHelpers): Promise<void> {
  const run = await getRun(deps.db, runId);
  if (!run) return;
  const config = await deps.configs.get(run);
  const task = config.llm.tasks.extract;
  const ids = await leaseExtract(deps.db, runId, task?.micro_batch.size ?? 8, LEASE_S);
  if (ids.length === 0) return requestRecompute(deps.db, runId);

  const issues = task ? llmConfigIssues(config.llm) : ["no extract task"];
  if (run.status === "cancelled" || !deps.llm || !task || issues.length > 0) {
    helpers.logger.warn(`run ${runId}: LLM extraction unavailable (${deps.llm ? issues.join("; ") : "no secret store"}); rule claims only`);
    await deps.db.transaction().execute(async (tx) => {
      await completeExtract(tx, runId, ids);
      // The unavailable-LLM path must drain every micro-batch too. Previously the final fetch
      // could leave >8 pending pages without another flush, preventing finalization forever.
      if (await countExtractPending(tx, runId) > 0) {
        await addJob(tx, TASKS.extractFlush, { runId }, { jobKey: `extract:${runId}`, maxAttempts: 5 });
      }
      await requestRecompute(tx, runId);
    });
    return;
  }

  const terms = relevanceTermsFor(config.keywords, { brandKeys: run.brandKeys, cityKey: run.cityKey, supplierTypes: run.supplierTypes });
  const ctx: ExtractContext = { deps, gateway: deps.llm(config.llm, config.budget), config, maxInputTokens: task.max_input_tokens, priorityWords: terms.targetTerms, sourcing: run.criteria?.sourcing, helpers };
  const targets = await extractTargets(deps.db, ids);
  // One broken page must not block the batch: its failure is counted and it is tried again later.
  const outcomes = await inParallel(targets, PARALLEL_CALLS, (target) => extractOne(ctx, target).catch((error: unknown): Outcome => ({ kind: "failed", error: message(error) })));
  await settleBatch(ctx, runId, ids, targets, outcomes);
}

export function extractFlush(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers): Promise<void> => {
    const { runId } = payloadSchema.parse(raw);
    try {
      await flush(deps, runId, helpers);
    } catch (error) {
      if (helpers.job.attempts < helpers.job.max_attempts) throw error;
      // Out of attempts (e.g. a broken config): drop the queue so the run can still finish on rule claims.
      const dropped = await deps.db.transaction().execute(async (tx) => {
        const count = await abandonRunExtract(tx, runId);
        await appendRunEvent(tx, runId, { type: "source.degraded", key: "llm:extract", state: "open", reason: `extract_flush lỗi: ${message(error).slice(0, 300)}` });
        await requestRecompute(tx, runId);
        return count;
      });
      helpers.logger.error(`run ${runId}: extract_flush gave up, ${dropped} pages left without LLM extraction: ${message(error)}`);
    }
  };
}
