/** `run_event` rows; the `run_event_notify` trigger publishes each id on channel `run_events` (SAD 08 §8.4). */
import type { Executor } from "../kysely.ts";

export interface RunEventPayload {
  readonly type: string;
  readonly [field: string]: unknown;
}

export async function appendRunEvent(db: Executor, runId: number | null, payload: RunEventPayload): Promise<number> {
  const row = await db
    .insertInto("run_event")
    .values({ run_id: runId, type: payload.type, payload: JSON.stringify(payload) })
    .returning("id")
    .executeTakeFirstOrThrow();
  return Number(row.id);
}

/** Whether the run already has an event of this type (to tell people once, not on every retry). */
export async function hasRunEvent(db: Executor, runId: number, type: string): Promise<boolean> {
  const row = await db.selectFrom("run_event").select("id").where("run_id", "=", String(runId)).where("type", "=", type).limit(1).executeTakeFirst();
  return row !== undefined;
}
