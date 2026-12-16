/**
 * Circuit breaker per `src:<source>` / `dom:<domain>` (SAD 04 §4.4). Pure: the caller loads the
 * row under `FOR UPDATE`, applies one of these functions and writes the result back.
 *
 * closed ─(≥ threshold failures)→ open ─(now ≥ open_until)→ half_open ─success→ closed
 *                                                              └─failure→ open, cooldown × 2 (≤ max)
 *
 * Half-open admits ONE probe: claiming it stores `half_open` with `openUntil = now + probeTimeoutS`,
 * and everyone else waits for the probe's outcome (or for the claim to expire if the prober died).
 */
export type CircuitState = "closed" | "open" | "half_open";

export interface CircuitRecord {
  readonly state: CircuitState;
  readonly consecutiveFailures: number;
  /** Cooldown of the current/last open period. */
  readonly cooldownS: number;
  readonly openedAt: Date | null;
  readonly openUntil: Date | null;
  readonly lastReason: string | null;
}

export interface CircuitPolicy {
  readonly failureThreshold: number;
  readonly cooldownS: number;
  readonly maxCooldownS: number;
  /** How long a claimed half-open probe blocks other callers. */
  readonly probeTimeoutS?: number;
}

const DEFAULT_PROBE_TIMEOUT_S = 120;

export type CircuitGate = { readonly allowed: true; readonly state: CircuitState } | { readonly allowed: false; readonly openUntil: Date };

export const DEFAULT_CIRCUIT_POLICY: CircuitPolicy = { failureThreshold: 5, cooldownS: 600, maxCooldownS: 7_200 };

export function closedCircuit(policy: CircuitPolicy): CircuitRecord {
  return { state: "closed", consecutiveFailures: 0, cooldownS: policy.cooldownS, openedAt: null, openUntil: null, lastReason: null };
}

/** The state as of `now`: an open circuit whose cooldown has elapsed is half-open. */
export function effectiveState(record: CircuitRecord, now: Date): CircuitState {
  if (record.state === "open" && record.openUntil && now >= record.openUntil) return "half_open";
  return record.state;
}

/** Whether the next request may go out; a half-open circuit admits only the caller that claimed the probe. */
export function circuitGate(record: CircuitRecord, now: Date): CircuitGate {
  if (record.state === "closed") return { allowed: true, state: "closed" };
  const until = record.openUntil ?? now;
  // open & cooling down, or half_open with a probe in flight: wait. Otherwise a probe may be claimed.
  return now < until ? { allowed: false, openUntil: until } : { allowed: true, state: "half_open" };
}

/** Claims the single half-open probe, or null when the circuit is closed or the slot is taken. */
export function claimProbe(record: CircuitRecord, now: Date, policy: CircuitPolicy): CircuitRecord | null {
  if (record.state === "closed" || (record.openUntil && now < record.openUntil)) return null;
  const leaseS = policy.probeTimeoutS ?? DEFAULT_PROBE_TIMEOUT_S;
  return { ...record, state: "half_open", openUntil: new Date(now.getTime() + leaseS * 1_000) };
}

function open(record: CircuitRecord, cooldownS: number, reason: string | null, now: Date): CircuitRecord {
  return {
    state: "open",
    consecutiveFailures: record.consecutiveFailures + 1,
    cooldownS,
    openedAt: now,
    openUntil: new Date(now.getTime() + cooldownS * 1_000),
    lastReason: reason,
  };
}

export function recordSuccess(record: CircuitRecord, now: Date, policy: CircuitPolicy): CircuitRecord {
  // A late success from a request started before the circuit opened does not close it.
  if (effectiveState(record, now) === "open") return record;
  return closedCircuit(policy);
}

export function recordFailure(record: CircuitRecord, reason: string | null, now: Date, policy: CircuitPolicy): CircuitRecord {
  const state = effectiveState(record, now);
  if (state === "half_open") return open(record, Math.min(record.cooldownS * 2, policy.maxCooldownS), reason, now);
  if (state === "open") return { ...record, consecutiveFailures: record.consecutiveFailures + 1, lastReason: reason };
  const failures = record.consecutiveFailures + 1;
  if (failures >= policy.failureThreshold) return open(record, policy.cooldownS, reason, now);
  return { ...record, consecutiveFailures: failures, lastReason: reason };
}
