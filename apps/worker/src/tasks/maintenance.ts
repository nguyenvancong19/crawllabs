/** Upload outbox, progress counters and periodic sweepers (SAD 04 §4.7, 07 §7.2). */
import { recoverRunWork, addJob, refreshRunProgress, releaseStaleReservations, stalePendingUploads } from "@sourcinghub/db";
import { uploadSpooled } from "@sourcinghub/infra";
import type { JobHelpers } from "graphile-worker";
import { z } from "zod";

import type { WorkerDeps } from "../deps.ts";
import { TASKS } from "./names.ts";

const uploadPayload = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) });
const progressPayload = z.object({ runId: z.int().positive() });

const STALE_UPLOAD_S = 600;
const SWEEP_BATCH = 500;

export function upload(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers): Promise<void> => {
    const { sha256 } = uploadPayload.parse(raw);
    const result = await uploadSpooled(deps.db, deps.blob, deps.spoolDir, sha256);
    helpers.logger.debug(`blob ${sha256}: uploaded ${result.uploaded.join(",") || "-"}, skipped ${result.skipped.join(",") || "-"}`);
  };
}

export function runProgress(deps: WorkerDeps) {
  return async (raw: unknown): Promise<void> => {
    await refreshRunProgress(deps.db, progressPayload.parse(raw).runId);
  };
}

/** Re-queues blobs whose upload job was lost (crash, purge); idempotent thanks to the job key. */
export function uploadSweeper(deps: WorkerDeps) {
  return async (_raw: unknown, helpers: JobHelpers): Promise<void> => {
    const stale = await stalePendingUploads(deps.db, STALE_UPLOAD_S, SWEEP_BATCH);
    for (const sha256 of stale) await addJob(deps.db, TASKS.upload, { sha256 }, { jobKey: `upload:${sha256}`, maxAttempts: 25 });
    if (stale.length > 0) helpers.logger.info(`upload_sweeper: re-queued ${stale.length} blobs`);
  };
}

export function budgetPrune(deps: WorkerDeps) {
  return async (_raw: unknown, helpers: JobHelpers): Promise<void> => {
    const released = await releaseStaleReservations(deps.db);
    if (released > 0) helpers.logger.warn(`budget_prune: released ${released} stale reservations`);
  };
}

/** Restore stranded batches/extraction after a crash or an earlier missing-continuation bug. */
export function runRecovery(deps: WorkerDeps) {
  return async (_raw: unknown, helpers: JobHelpers): Promise<void> => {
    const repaired = await recoverRunWork(deps.db);
    if (Object.values(repaired).some(Boolean)) helpers.logger.info(`run_recovery: ${JSON.stringify(repaired)}`);
  };
}
