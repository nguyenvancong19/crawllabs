/**
 * W4 recompute and W5 finalize (SAD 04 §4.3). Recompute runs the pure pipeline over every claim of
 * the run (dedup → classify → cross-check → risk → score → shortlist) and stores a snapshot; it is
 * debounced and serialised per run (`queueName=run:<id>`). When nothing is left to fetch or extract,
 * finalize stores the final snapshot, closes the run, creates the export and notifies.
 */
import { finalRunStatus, isPipelineIdle, llmConfigIssues, recompute, type LlmTypeSuggestion, type Snapshot, type SupplierResult } from "@sourcinghub/core";
import {
  addJob,
  completeRun,
  createExportFile,
  failRun,
  getRun,
  loadConfigVersions,
  loadReferenceItems,
  loadRegistryEntries,
  loadRunClaims,
  persistSnapshot,
  pipelineCounts,
  todayOf,
  type Executor,
  type RunRecord,
  type SnapshotTrigger,
} from "@sourcinghub/db";
import { exportConfigSchema } from "@sourcinghub/export";
import type { JobHelpers } from "graphile-worker";
import { z } from "zod";

import type { WorkerDeps } from "../deps.ts";
import { PIPELINE_MAX_ATTEMPTS, requestRecompute } from "../pipeline.ts";
import type { RunConfig } from "../run-config.ts";
import { TASKS } from "./names.ts";

const recomputePayload = z.object({
  runId: z.int().positive(),
  trigger: z.enum(["incremental", "recompute"]).default("incremental"),
  requestId: z.uuid().nullish(),
});
const finalizePayload = z.object({ runId: z.int().positive() });

const MAX_LLM_CLASSIFY = 200;
const CLASSIFY_FIELDS = ["name", "legal_name", "self_described_type", "wholesale_signals", "brands", "scale_signals", "trade_signals", "authorization_claims", "website", "address", "1688"];

const CLASSIFY_PARALLEL = 4;

/** LLM type suggestions for suppliers no rule could classify (cached per input, so re-runs are free). */
async function llmTypes(deps: WorkerDeps, run: RunRecord, config: RunConfig, unclassified: readonly SupplierResult[], helpers: JobHelpers): Promise<Map<string, LlmTypeSuggestion>> {
  const types = new Map<string, LlmTypeSuggestion>();
  if (!deps.llm || !config.llm.tasks.classify || llmConfigIssues(config.llm).length > 0) return types;
  const labels = config.classify.labels as [string, ...string[]];
  const schema = z.object({ label: z.enum(labels), reason: z.string().max(500) });
  const gateway = deps.llm(config.llm, config.budget);
  const queue = unclassified.slice(0, MAX_LLM_CLASSIFY);
  let stopped = false;
  let failures = 0;
  const worker = async () => {
    for (let supplier = queue.shift(); supplier && !stopped; supplier = queue.shift()) {
      const facts = Object.fromEntries(CLASSIFY_FIELDS.flatMap((f) => (supplier.record[f] === undefined ? [] : [[f, supplier.record[f]]])));
      const result = await gateway.run({ task: "classify", input: JSON.stringify(facts).slice(0, 4_000), schema, schemaVersion: "1", runId: run.id });
      if (result.status === "ok") types.set(supplier.supplierKey, result.output);
      else if (result.status === "deferred" || result.status === "budget") {
        if (!stopped) helpers.logger.info(`run ${run.id}: LLM classify ${result.status}; remaining suppliers keep the default type`);
        stopped = true;
      } else failures++;
    }
  };
  await Promise.all(Array.from({ length: CLASSIFY_PARALLEL }, worker));
  if (failures > 0) helpers.logger.warn(`run ${run.id}: LLM classify failed for ${failures} suppliers (they keep the default type)`);
  return types;
}

async function computeSnapshot(deps: WorkerDeps, run: RunRecord, config: RunConfig, helpers: JobHelpers): Promise<Snapshot> {
  const inputs = {
    claims: await loadRunClaims(deps.db, run.id),
    targets: { brandKeys: run.brandKeys, cityKey: run.cityKey, supplierTypes: run.supplierTypes },
    today: todayOf(run),
    referenceItems: await loadReferenceItems(deps.db, run.referenceListId),
    registryByKey: await loadRegistryEntries(deps.db),
  };
  const pipelineConfig = { keywords: config.keywords, classify: config.classify, risk: config.risk, scoring: config.scoring };
  const first = recompute(inputs, pipelineConfig);
  // No rule decided, or only a weak fallback rule did: the LLM may know better.
  const unclassified = first.suppliers.filter((s) => s.decision.source === "default" || s.decision.fallback === true);
  if (unclassified.length === 0 || run.criteria?.apify_replay) return first;
  const suggestions = await llmTypes(deps, run, config, unclassified, helpers);
  return suggestions.size === 0 ? first : recompute({ ...inputs, llmTypes: suggestions }, pipelineConfig);
}

function persistOptions(run: RunRecord, trigger: SnapshotTrigger, requestId: string | null = null) {
  return { runId: run.id, trigger, configVersions: run.configVersions as Record<string, number>, requestId, skipIfUnchanged: trigger === "incremental" };
}

const ACTIVE = new Set(["running", "partial"]);
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** On the last attempt a deterministic failure (broken config, bad data) fails the run instead of leaving it open. */
async function failRunOnLastAttempt(deps: WorkerDeps, runId: number, step: string, error: unknown, helpers: JobHelpers): Promise<void> {
  if (helpers.job.attempts < helpers.job.max_attempts) throw error;
  helpers.logger.error(`run ${runId}: ${step} gave up: ${message(error)}`);
  await failRun(deps.db, runId, `${step} lỗi sau ${helpers.job.max_attempts} lần: ${message(error).slice(0, 300)}`);
}

export function recomputeRun(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers): Promise<void> => {
    const { runId, trigger, requestId } = recomputePayload.parse(raw);
    try {
      const run = await getRun(deps.db, runId);
      if (!run || (trigger === "incremental" && !ACTIVE.has(run.status))) return;
      const config = await deps.configs.get(run);
      const result = await computeSnapshot(deps, run, config, helpers);
      const saved = await persistSnapshot(deps.db, result, persistOptions(run, trigger, requestId ?? null));
      if (saved.created) helpers.logger.info(`run ${runId}: snapshot #${saved.seq} (${saved.counts.suppliers} suppliers, ${saved.counts.shortlist} shortlisted)`);
      if (ACTIVE.has(run.status) && isPipelineIdle(await pipelineCounts(deps.db, runId))) {
        await addJob(deps.db, TASKS.finalize, { runId }, { jobKey: `finalize:${runId}`, queueName: `run:${runId}`, maxAttempts: PIPELINE_MAX_ATTEMPTS });
      }
    } catch (error) {
      await failRunOnLastAttempt(deps, runId, "recompute", error, helpers);
    }
  };
}

/** Export of the final snapshot, in the link mode of the run's pinned export config. */
async function exportRequest(deps: WorkerDeps, run: RunRecord, tx: Executor, helpers: JobHelpers) {
  const versionId = run.configVersions.export;
  if (versionId === undefined) return null;
  const [version] = await loadConfigVersions(tx, [versionId]);
  const format = exportConfigSchema.parse(version?.body).format;
  const signed = format.evidence_link === "signed";
  if (signed && !deps.evidenceLinkSecret) helpers.logger.warn(`run ${run.id}: export config asks for signed links but EVIDENCE_LINK_SECRET is unset; using ui links`);
  const linkMode = signed && deps.evidenceLinkSecret ? "signed" : "ui";
  const linkExpiresAt = linkMode === "signed" ? new Date(Date.now() + format.signed_link_ttl_days * 86_400_000) : null;
  return { format: "xlsx" as const, linkMode, linkExpiresAt, exportConfigVersionId: versionId } as const;
}

async function finalize(deps: WorkerDeps, runId: number, helpers: JobHelpers): Promise<void> {
  const run = await getRun(deps.db, runId);
  if (!run || !ACTIVE.has(run.status)) return;
  // New work appeared since the recompute that scheduled us: try again after it.
  if (!isPipelineIdle(await pipelineCounts(deps.db, runId))) return requestRecompute(deps.db, runId);

  const config = await deps.configs.get(run);
  // The LLM classify calls happen here, outside the transaction.
  const result = await computeSnapshot(deps, run, config, helpers);
  const outcome = await deps.db.transaction().execute(async (tx) => {
    const locked = await tx.selectFrom("run").select("status").where("id", "=", String(runId)).forUpdate().executeTakeFirst();
    if (!locked || !ACTIVE.has(locked.status)) return null;
    // Re-checked under the run lock: nothing may have been queued while the snapshot was computed.
    const state = await pipelineCounts(tx, runId);
    if (!isPipelineIdle(state)) return "busy" as const;
    const saved = await persistSnapshot(tx, result, persistOptions(run, "finalize"));
    const status = finalRunStatus(state);
    if (!(await completeRun(tx, runId, status))) return null;
    const request = await exportRequest(deps, run, tx, helpers);
    if (request) {
      const exportId = await createExportFile(tx, { runId, snapshotId: saved.snapshotId, ...request });
      await addJob(tx, TASKS.export, { exportId }, { jobKey: `export:${exportId}`, maxAttempts: 3 });
    }
    return { saved, status };
  });
  if (outcome === "busy") return requestRecompute(deps.db, runId);
  if (!outcome) return;
  const { saved, status } = outcome;
  helpers.logger.info(`run ${runId}: ${status} with snapshot #${saved.seq}`);
  const outcomes = await deps.notifier?.(config.notify)?.notify({ type: "run.status_changed", run_id: runId, status, suppliers: saved.counts.suppliers, shortlist: saved.counts.shortlist });
  for (const failed of outcomes?.filter((o) => !o.ok) ?? []) helpers.logger.warn(`notify ${failed.channel} failed: ${failed.error}`);
}

export function finalizeRun(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers): Promise<void> => {
    const { runId } = finalizePayload.parse(raw);
    try {
      await finalize(deps, runId, helpers);
    } catch (error) {
      await failRunOnLastAttempt(deps, runId, "finalize", error, helpers);
    }
  };
}
