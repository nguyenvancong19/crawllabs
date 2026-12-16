import { parseCronItems, type ParsedCronItem, type TaskList } from "graphile-worker";

import type { WorkerDeps } from "../deps.ts";
import { apifyCostSync } from "./apify-cost-sync.ts";
import { discoverApify } from "./apify-discovery.ts";
import { discover1688 } from "./alibaba1688.ts";
import { discover } from "./discover.ts";
import { exportSnapshot } from "./export.ts";
import { extractFlush } from "./extract-flush.ts";
import { fetchHit } from "./fetch.ts";
import { keywordWave } from "./keyword-wave.ts";
import { browserHeartbeat, browserUpkeep, profileSessionChecks } from "./browser-maintenance.ts";
import { budgetPrune, runRecovery, runProgress, upload, uploadSweeper } from "./maintenance.ts";
import { fetchTask, TASKS } from "./names.ts";
import { finalizeRun, recomputeRun } from "./recompute.ts";
import { render } from "./render.ts";

/** Jobs this process runs. Egress-only nodes (`role: fetch`) register just their own fetch task. */
export function taskList(deps: WorkerDeps, role: "all" | "fetch" = "all"): TaskList {
  const fetch = { [fetchTask(deps.egress)]: fetchHit(deps) };
  if (role === "fetch") return fetch;
  return {
    ...fetch,
    [TASKS.keywordWave]: keywordWave(deps),
    [TASKS.discover]: discover(deps),
    [TASKS.apifyCostSync]: apifyCostSync(deps),
    [TASKS.discoverApify]: discoverApify(deps),
    [TASKS.discover1688]: discover1688(deps),
    [TASKS.render]: render(deps),
    [TASKS.extractFlush]: extractFlush(deps),
    [TASKS.recompute]: recomputeRun(deps),
    [TASKS.finalize]: finalizeRun(deps),
    [TASKS.export]: exportSnapshot(deps),
    [TASKS.upload]: upload(deps),
    [TASKS.runProgress]: runProgress(deps),
    [TASKS.runRecovery]: runRecovery(deps),
    [TASKS.uploadSweeper]: uploadSweeper(deps),
    [TASKS.budgetPrune]: budgetPrune(deps),
    [TASKS.browserHeartbeat]: browserHeartbeat(deps),
    [TASKS.browserUpkeep]: browserUpkeep(deps),
    [TASKS.profileSessionChecks]: profileSessionChecks(deps),
  };
}

/** Periodic tasks (SAD 04 §4.7) owned by the main node only. */
export function cronItems(role: "all" | "fetch" = "all"): ParsedCronItem[] {
  if (role === "fetch") return [];
  return parseCronItems([
    { task: TASKS.apifyCostSync, match: "* * * * *", options: { backfillPeriod: 0, jobKey: "cron:apify_cost_sync", queueName: "apify-cost" } },
    { task: TASKS.runRecovery, match: "* * * * *", options: { backfillPeriod: 0, jobKey: "cron:run_recovery" } },
    { task: TASKS.uploadSweeper, match: "*/10 * * * *", options: { backfillPeriod: 0, jobKey: "cron:upload_sweeper" } },
    { task: TASKS.budgetPrune, match: "17 * * * *", options: { backfillPeriod: 0, jobKey: "cron:budget_prune" } },
    { task: TASKS.browserHeartbeat, match: "* * * * *", options: { backfillPeriod: 0, jobKey: "cron:browser_heartbeat" } },
    { task: TASKS.browserUpkeep, match: "* * * * *", options: { backfillPeriod: 0, jobKey: "cron:browser_upkeep" } },
    { task: TASKS.profileSessionChecks, match: "*/15 * * * *", options: { backfillPeriod: 0, jobKey: "cron:profile_session_checks" } },
  ]);
}
