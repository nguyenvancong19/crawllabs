/** Shared pipeline steps: debounced recompute requests and source groups of evidence. */
import { addJob, blobSimhash, secondsFromNow, similarDirectoryPage, type Executor } from "@sourcinghub/db";

import { TASKS } from "./tasks/names.ts";

export const RECOMPUTE_DEBOUNCE_S = 30;
/** recompute/finalize failing this often fail the run instead of retrying for days. */
export const PIPELINE_MAX_ATTEMPTS = 5;

/** One pending recompute per run; later requests keep its schedule (SAD 04 §4.3 debounce). */
export async function requestRecompute(db: Executor, runId: number, delayS: number = RECOMPUTE_DEBOUNCE_S): Promise<void> {
  await addJob(db, TASKS.recompute, { runId }, {
    jobKey: `recompute:${runId}`,
    jobKeyMode: "preserve_run_at",
    queueName: `run:${runId}`,
    runAt: secondsFromNow(delayS),
    maxAttempts: PIPELINE_MAX_ATTEMPTS,
  });
}

export function directoryGroupKey(simhash: bigint): string {
  return `dir:${BigInt.asUintN(64, simhash).toString(16).padStart(16, "0")}`;
}

/** `site:<domain>`, or for directory pages the group of the first near-identical page in the run. */
export async function sourceGroupOf(
  db: Executor,
  runId: number,
  page: { readonly sourceType: string; readonly domain: string | null; readonly sha256?: string; readonly simhash?: bigint | null },
): Promise<string> {
  if (page.sourceType === "1688") return `1688:${page.domain ?? "unknown"}`;
  if (page.sourceType !== "directory") return `site:${page.domain ?? "unknown"}`;
  const simhash = page.simhash ?? (page.sha256 ? await blobSimhash(db, page.sha256) : null);
  if (simhash === null) return `dir:${page.sha256 ?? "unknown"}`;
  return directoryGroupKey((await similarDirectoryPage(db, runId, simhash)) ?? simhash);
}
