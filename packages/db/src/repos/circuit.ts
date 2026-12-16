/**
 * Circuit breaker state in `source_health` (SAD 04 §4.4). Transitions are the pure functions of
 * `@sourcinghub/core`; this module serialises them per key (`FOR UPDATE`) and emits
 * `source.degraded` / `source.recovered` run events when the state changes.
 */
import {
  circuitGate,
  claimProbe,
  effectiveState,
  recordFailure,
  recordSuccess,
  type CircuitGate,
  type CircuitPolicy,
  type CircuitRecord,
  type CircuitState,
} from "@sourcinghub/core";

import type { Db, Tx } from "../kysely.ts";
import { appendRunEvent } from "./run-events.ts";

type Row = { state: string; consecutive_failures: number; cooldown_s: number; opened_at: Date | null; open_until: Date | null; last_reason: string | null };

function toRecord(row: Row): CircuitRecord {
  return {
    state: row.state as CircuitState,
    consecutiveFailures: row.consecutive_failures,
    cooldownS: row.cooldown_s,
    openedAt: row.opened_at,
    openUntil: row.open_until,
    lastReason: row.last_reason,
  };
}

const COLUMNS = ["state", "consecutive_failures", "cooldown_s", "opened_at", "open_until", "last_reason"] as const;

async function lockRecord(tx: Tx, key: string, policy: CircuitPolicy): Promise<CircuitRecord> {
  await tx
    .insertInto("source_health")
    .values({ key, cooldown_s: policy.cooldownS, max_cooldown_s: policy.maxCooldownS })
    .onConflict((oc) => oc.column("key").doNothing())
    .execute();
  const row = await tx.selectFrom("source_health").select(COLUMNS).where("key", "=", key).forUpdate().executeTakeFirst();
  if (!row) throw new Error(`source_health row for ${JSON.stringify(key)} vanished after insert`);
  return toRecord(row);
}

/**
 * Whether a request to `key` may go out now; unknown keys are closed. When the cooldown has ended,
 * exactly one caller wins the half-open probe (row lock + claim); the others keep waiting.
 */
export async function checkCircuit(db: Db, key: string, policy: CircuitPolicy, now: Date = new Date()): Promise<CircuitGate> {
  const row = await db.selectFrom("source_health").select(COLUMNS).where("key", "=", key).executeTakeFirst();
  if (!row) return { allowed: true, state: "closed" };
  const gate = circuitGate(toRecord(row), now);
  if (!gate.allowed || gate.state === "closed") return gate;
  return db.transaction().execute(async (tx) => {
    const locked = toRecord(await tx.selectFrom("source_health").select(COLUMNS).where("key", "=", key).forUpdate().executeTakeFirstOrThrow());
    const claimed = claimProbe(locked, now, policy);
    // Lost the race: another caller holds the probe (wait), or its probe already closed the circuit (go).
    if (!claimed) return circuitGate(locked, now);
    await tx.updateTable("source_health").set({ state: claimed.state, open_until: claimed.openUntil, updated_at: now }).where("key", "=", key).execute();
    return { allowed: true, state: "half_open" } as const;
  });
}

export type Outcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Records one request outcome; returns the new record and whether the state changed. */
export async function recordOutcome(
  db: Db,
  key: string,
  outcome: Outcome,
  policy: CircuitPolicy,
  now: Date = new Date(),
): Promise<{ readonly record: CircuitRecord; readonly changed: boolean }> {
  return db.transaction().execute(async (tx) => {
    const before = await lockRecord(tx, key, policy);
    const after = outcome.ok ? recordSuccess(before, now, policy) : recordFailure(before, outcome.reason, now, policy);
    await tx
      .updateTable("source_health")
      .set({
        state: after.state,
        consecutive_failures: after.consecutiveFailures,
        cooldown_s: after.cooldownS,
        max_cooldown_s: policy.maxCooldownS,
        opened_at: after.openedAt,
        open_until: after.openUntil,
        last_reason: after.lastReason,
        updated_at: now,
      })
      .where("key", "=", key)
      .execute();
    // Compare with the state as of `now`: an elapsed open circuit is half-open, and failing that probe re-opens it.
    const changed = effectiveState(before, now) !== after.state;
    if (changed && (after.state === "open" || after.state === "closed")) {
      await appendRunEvent(tx, null, {
        type: after.state === "open" ? "source.degraded" : "source.recovered",
        key,
        state: after.state,
        open_until: after.openUntil?.toISOString() ?? null,
        reason: after.lastReason,
      });
    }
    return { record: after, changed };
  });
}
