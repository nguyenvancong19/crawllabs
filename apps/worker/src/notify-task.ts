/** Tells people (notify.yaml `human_task.opened`) that a 1688 profile waits for a login or CAPTCHA. */
import type { NotifyConfig } from "@sourcinghub/core";
import type { TaskRecord } from "@sourcinghub/db";
import type { JobHelpers } from "graphile-worker";

import type { WorkerDeps } from "./deps.ts";

/** Sent after the opening transaction commits; a failing channel is logged, never retried by the job. */
export async function notifyTaskOpened(deps: WorkerDeps, notify: NotifyConfig, task: TaskRecord, logger: JobHelpers["logger"]): Promise<void> {
  const outcomes = await deps.notifier?.(notify)?.notify({
    type: "human_task.opened",
    task_id: task.id,
    kind: task.kind,
    run_id: task.runId,
    profile_id: task.profileId,
    reason: task.reason,
  });
  for (const failed of outcomes?.filter((o) => !o.ok) ?? []) logger.warn(`notify ${failed.channel} failed: ${failed.error}`);
}
