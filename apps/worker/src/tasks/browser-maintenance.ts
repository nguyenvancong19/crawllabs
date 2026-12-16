/**
 * Periodic upkeep of browser hosts and profiles (plan v2 Bước 7b/9): host heartbeats (which also
 * tell which profiles really run), expired leases, finished cooldowns, overdue human tasks, and a
 * periodic session check of idle logged-in profiles so a lost login is noticed before a run needs it.
 */
import {
  addJob,
  finishQueryAttempt,
  getQueryLog,
  endCooldowns,
  expireProfileLeases,
  expireTasks,
  getHost,
  listHosts,
  profilesDueForCheck,
  recordHostHeartbeat,
} from "@sourcinghub/db";
import { checkProfileSession, hostClient } from "@sourcinghub/infra";
import { sql } from "kysely";
import { activeNotifyConfig, activeSiteConfig } from "../active-config.ts";
import { notifyTaskOpened } from "../notify-task.ts";
import { requestRecompute } from "../pipeline.ts";
import { TASKS } from "./names.ts";
import type { JobHelpers } from "graphile-worker";

import type { WorkerDeps } from "../deps.ts";

/** A host silent for longer than this is offline (one missed beat only degrades it). */
const OFFLINE_AFTER_MS = 90_000;

export function browserHeartbeat(deps: WorkerDeps) {
  return async (_raw: unknown, helpers: JobHelpers): Promise<void> => {
    if (!deps.secrets) return;
    for (const host of await listHosts(deps.db)) {
      try {
        const status = await (await hostClient(deps.db, deps.secrets, host.id)).status();
        await recordHostHeartbeat(deps.db, host.id, { status: "online", running: status.profiles.length, version: status.version, runningProfiles: status.profiles.map((p) => p.profile_id) });
      } catch (error) {
        const seen = (await getHost(deps.db, host.id))?.lastSeenAt?.getTime() ?? 0;
        const status = Date.now() - seen > OFFLINE_AFTER_MS ? "offline" : "degraded";
        if (status !== host.status) helpers.logger.warn(`browser host ${host.id}: ${status} (${(error as Error).message})`);
        await recordHostHeartbeat(deps.db, host.id, { status });
      }
    }
  };
}

export function browserUpkeep(deps: WorkerDeps) {
  return async (_raw: unknown, helpers: JobHelpers): Promise<void> => {
    const freed = await expireProfileLeases(deps.db);
    const rested = await endCooldowns(deps.db);
    const expired = await expireTasks(deps.db);
    if (freed.length > 0) helpers.logger.warn(`profiles ${freed.join(", ")}: lease expired, back to ready`);
    if (rested.length > 0) helpers.logger.info(`profiles ${rested.join(", ")}: cooldown over`);
    for (const task of expired) {
      for (const queryId of task.queryLogIds) {
        const ql = await getQueryLog(deps.db, queryId);
        if (!ql || ql.status !== "waiting_human") continue;
        await finishQueryAttempt(deps.db, queryId, { status: "error", attempt: "error", reasonCode: "HUMAN_TIMEOUT", reasonDetail: "Hết hạn chờ đăng nhập/xác minh 1688", startedAt: new Date() });
        await sql`UPDATE raw_hit h SET fetch_status = 'error' WHERE h.run_id = ${ql.runId} AND h.source = 'alibaba1688' AND h.fetch_status = 'pending'
          AND NOT EXISTS (SELECT 1 FROM raw_hit_query x JOIN query_log q ON q.id = x.query_log_id WHERE x.raw_hit_id = h.id AND q.status IN ('pending', 'scheduled', 'running', 'waiting_human'))`.execute(deps.db);
        await addJob(deps.db, TASKS.runProgress, { runId: ql.runId }, { jobKey: `progress:${ql.runId}` });
        await requestRecompute(deps.db, ql.runId);
      }
    }
    if (expired.length > 0) helpers.logger.warn(`human tasks ${expired.map((t) => t.id).join(", ")}: expired without a person`);
  };
}

export function profileSessionChecks(deps: WorkerDeps) {
  return async (_raw: unknown, helpers: JobHelpers): Promise<void> => {
    if (!deps.secrets) return;
    const cfg = await activeSiteConfig(deps.db);
    for (const profile of await profilesDueForCheck(deps.db, cfg.session_check_every_min)) {
      try {
        const outcome = await checkProfileSession({ db: deps.db, secrets: deps.secrets }, profile.id, cfg);
        if (!outcome.loggedIn) helpers.logger.warn(`profile ${profile.id}: ${outcome.note}; human task #${outcome.task?.id} opened`);
        if (outcome.task?.opened) await notifyTaskOpened(deps, await activeNotifyConfig(deps.db), outcome.task, helpers.logger);
      } catch (error) {
        helpers.logger.warn(`profile ${profile.id}: session check failed: ${(error as Error).message}`);
      }
    }
  };
}
