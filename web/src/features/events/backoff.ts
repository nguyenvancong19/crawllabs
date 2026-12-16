/** Reconnect delays: 1s → 2s → 5s → 10s → 20s → 30s (cap). */
export const BACKOFF_STEPS_MS = [1_000, 2_000, 5_000, 10_000, 20_000, 30_000] as const;
export const MAX_BACKOFF_MS = 30_000;

/** A connection that has been silent this long (no event, no open) is treated as dead. */
export const STALE_AFTER_MS = 45_000;

/** Delay before reconnect attempt `attempt` (0-based). */
export function backoffDelay(attempt: number): number {
  if (!Number.isFinite(attempt) || attempt < 0) return BACKOFF_STEPS_MS[0];
  const index = Math.min(Math.floor(attempt), BACKOFF_STEPS_MS.length - 1);
  return Math.min(BACKOFF_STEPS_MS[index] ?? MAX_BACKOFF_MS, MAX_BACKOFF_MS);
}
