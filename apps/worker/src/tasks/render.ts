/**
 * Screenshot of a relevant page (SAD 05 §5.2 Evidence): full-page WebP cut at `max_height_px`,
 * plus a 480 px wide thumbnail of the top, spooled and handed to the upload outbox.
 */
import { bucketOf } from "@sourcinghub/core";
import { addJob, getEvidence, getRun, recordOutcome, setShotStatus } from "@sourcinghub/db";
import { evidenceKey, spoolEvidence } from "@sourcinghub/infra";
import type { JobHelpers } from "graphile-worker";
import sharp from "sharp";
import { z } from "zod";

import type { WorkerDeps } from "../deps.ts";
import { gate, reschedule } from "../guard.ts";
import { TASKS } from "./names.ts";

export const renderPayload = z.object({ evidenceId: z.int().positive() });

const THUMB_WIDTH = 480;
const THUMB_SOURCE_HEIGHT = 1_440;
/** Upper bound for decoding a capture (≈ 1366 × 29 000); captures are clipped well below it. */
const MAX_INPUT_PIXELS = 40_000_000;

export async function toWebp(png: Uint8Array, maxHeight: number, quality: number): Promise<{ shot: Buffer; thumb: Buffer }> {
  const meta = await sharp(png).metadata();
  const width = meta.width ?? 1;
  const height = Math.min(meta.height ?? 1, maxHeight);
  const shot = await sharp(png, { limitInputPixels: MAX_INPUT_PIXELS }).extract({ left: 0, top: 0, width, height }).webp({ quality }).toBuffer();
  const thumb = await sharp(png, { limitInputPixels: MAX_INPUT_PIXELS })
    .extract({ left: 0, top: 0, width, height: Math.min(height, THUMB_SOURCE_HEIGHT) })
    .resize({ width: THUMB_WIDTH })
    .webp({ quality })
    .toBuffer();
  return { shot, thumb };
}

export function render(deps: WorkerDeps) {
  return async (raw: unknown, helpers: JobHelpers): Promise<void> => {
    const { evidenceId } = renderPayload.parse(raw);
    const evidence = await getEvidence(deps.db, evidenceId);
    if (!deps.renderer || !evidence?.blobSha256 || !evidence.finalUrl || evidence.shotStatus === "done") return;
    const run = evidence.runId === null ? null : await getRun(deps.db, evidence.runId);
    if (!run || run.status === "cancelled") return;
    const website = (await deps.configs.get(run)).sources.website;
    const { screenshot } = website;
    const sha = evidence.blobSha256;
    const site = evidence.domain ?? new URL(evidence.finalUrl).hostname;
    const policy = { failureThreshold: website.circuit.failure_threshold, cooldownS: website.circuit.cooldown_s, maxCooldownS: 7_200 };

    // The browser loads the page and its resources: pace it like a fetch of that domain.
    const passage = await gate(deps, { key: `dom:${site}`, policy }, [{ key: `dom:${site}`, cost: 1, ...bucketOf(website.per_domain.rate) }]);
    if (!passage.ok) {
      await reschedule(deps.db, TASKS.render, { evidenceId }, passage.waitS, { queueName: "render", maxAttempts: 3 });
      return;
    }

    await setShotStatus(deps.db, sha, "pending");
    try {
      const capture = await deps.renderer.screenshot(evidence.finalUrl, screenshot.max_height_px);
      if (capture.status !== null && capture.status >= 400) {
        // Blocked or gone since the fetch: never retried automatically (HĐ 9.4), no screenshot kept.
        await recordOutcome(deps.db, `dom:${site}`, { ok: false, reason: `HTTP_${capture.status}` }, policy);
        await setShotStatus(deps.db, sha, "failed");
        return;
      }
      const { shot, thumb } = await toWebp(capture.png, screenshot.max_height_px, screenshot.quality);
      await spoolEvidence(deps.spoolDir, sha, { "shot.webp": shot, "shot-thumb.webp": thumb });
    } catch (error) {
      if (helpers.job.attempts < helpers.job.max_attempts) throw error;
      await setShotStatus(deps.db, sha, "failed");
      helpers.logger.warn(`screenshot of evidence ${evidenceId} failed: ${(error as Error).message}`);
      return;
    }
    await deps.db.transaction().execute(async (tx) => {
      await setShotStatus(tx, sha, "done", { shot: evidenceKey(sha, "shot.webp"), thumb: evidenceKey(sha, "shot-thumb.webp") });
      // A new job (not the pending one's key): the page upload may already have finished.
      await addJob(tx, TASKS.upload, { sha256: sha }, { jobKey: `upload:${sha}:shot`, maxAttempts: 25 });
    });
  };
}
