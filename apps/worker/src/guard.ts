/**
 * "Never sleep, reschedule" (SAD 04 §4.4): before touching a source, check its circuit and take its
 * rate tokens; when either says wait, the job re-enqueues itself for later and returns at once.
 */
import type { CircuitPolicy } from "@sourcinghub/core";
import { addJob, checkCircuit, rateTakeAll, secondsFromNow, type Bucket, type Executor, type JobSpec } from "@sourcinghub/db";

import type { WorkerDeps } from "./deps.ts";

export type Gate = { readonly ok: true } | { readonly ok: false; readonly reason: "CIRCUIT_OPEN" | "RATE_LIMITED"; readonly waitS: number };

export async function gate(
  deps: WorkerDeps,
  circuit: { readonly key: string; readonly policy: CircuitPolicy } | null,
  buckets: readonly Bucket[],
): Promise<Gate> {
  if (circuit) {
    const state = await checkCircuit(deps.db, circuit.key, circuit.policy);
    if (!state.allowed) return { ok: false, reason: "CIRCUIT_OPEN", waitS: Math.max(1, (state.openUntil.getTime() - Date.now()) / 1_000) };
  }
  const wait = await rateTakeAll(deps.db, buckets);
  return wait > 0 ? { ok: false, reason: "RATE_LIMITED", waitS: wait } : { ok: true };
}

/** A fresh job with the same payload and queue, later; the current job then ends normally. */
export async function reschedule(db: Executor, task: string, payload: unknown, delayS: number, spec: JobSpec = {}): Promise<void> {
  await addJob(db, task, payload, { ...spec, jobKey: undefined, runAt: secondsFromNow(Math.max(1, delayS)) });
}

export function jitter(deps: WorkerDeps, [min, max]: readonly [number, number]): number {
  return min + deps.random() * Math.max(0, max - min);
}
