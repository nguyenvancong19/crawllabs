/**
 * Enqueue graphile-worker jobs from SQL, inside the caller's transaction (ADR 0013): the job exists
 * if and only if the data that motivated it was committed.
 */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";

export interface JobSpec {
  /** Serial queue: jobs with the same queue name never run concurrently (`run:<id>`, `dom:<domain>`). */
  readonly queueName?: string;
  readonly runAt?: Date;
  readonly maxAttempts?: number;
  /** De-duplication key; with `preserve_run_at` a pending job keeps its schedule (debounce). */
  readonly jobKey?: string;
  readonly jobKeyMode?: "replace" | "preserve_run_at";
  readonly priority?: number;
}

export async function addJob(db: Executor, task: string, payload: unknown, spec: JobSpec = {}): Promise<void> {
  await sql`
    SELECT graphile_worker.add_job(
      ${task},
      ${JSON.stringify(payload)}::json,
      queue_name => ${spec.queueName ?? null}::text,
      run_at => ${spec.runAt ?? null}::timestamptz,
      max_attempts => ${spec.maxAttempts ?? null}::int,
      job_key => ${spec.jobKey ?? null}::text,
      priority => ${spec.priority ?? null}::int,
      job_key_mode => ${spec.jobKeyMode ?? "replace"}::text
    )
  `.execute(db);
}

export function secondsFromNow(seconds: number, now: Date = new Date()): Date {
  return new Date(now.getTime() + seconds * 1_000);
}
