import type { SseEventData, SseEventType } from "@/api/types";

/** Every `event:` name the API can emit (mirrors SseEventData in the OpenAPI contract). */
export const SSE_EVENT_TYPES = [
  "run.status_changed", "run.progress", "query.updated", "run.snapshot_updated",
  "export.ready", "export.failed", "budget.warning", "budget.exceeded",
  "source.degraded", "source.recovered",
  "human_task.opened", "human_task.claimed", "human_task.released", "human_task.resolved", "human_task.expired",
  "profile.status_changed", "profile.session_checked", "profile.lease_changed",
  "proxy.probe_result", "host.status_changed",
] as const satisfies readonly SseEventType[];

const KNOWN = new Set<string>(SSE_EVENT_TYPES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse the JSON `data:` of one SSE message. Returns null for malformed or unknown payloads so a
 * bad frame never breaks the stream. The `event:` name wins over a missing/mismatched `type`.
 */
export function parseEventData(eventName: string, raw: string): SseEventData | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const type = KNOWN.has(eventName) ? eventName : parsed.type;
  if (typeof type !== "string" || !KNOWN.has(type)) return null;
  return { ...parsed, type } as SseEventData;
}
