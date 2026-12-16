import type { VncClaim } from "@/api/types";

/**
 * Hand-off of a claim from the button that obtained it to the session page, so the session's
 * first connection uses that token instead of claiming again. One-shot and short-lived: a
 * stale or already-used token would only cost one failed handshake.
 */
const stash = new Map<number, { claim: VncClaim; at: number }>();
const MAX_AGE_MS = 30_000;

export function stashClaim(taskId: number, claim: VncClaim): void {
  stash.set(taskId, { claim, at: Date.now() });
}

export function takeStashedClaim(taskId: number): VncClaim | undefined {
  const entry = stash.get(taskId);
  stash.delete(taskId);
  if (!entry || Date.now() - entry.at > MAX_AGE_MS) return undefined;
  return Date.parse(entry.claim.token_expires_at) > Date.now() ? entry.claim : undefined;
}
