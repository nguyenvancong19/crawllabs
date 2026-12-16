/**
 * SSE event payloads (docs/sad/08-api.md §8.4).
 *
 * The stream itself is `text/event-stream`; these schemas document the `data:` JSON of each event
 * type so the web client can generate typed handlers. The `event:` field equals `type`.
 */
import { z } from "zod";

import {
  CircuitState,
  HostStatus,
  HumanTaskKind,
  model,
  nullableDatetime,
  ProfileStatus,
  ProxyStatus,
  QueryStatus,
  ReasonCode,
  RunStatus,
  SnapshotTrigger,
} from "./common.ts";
import { RunProgress, SnapshotCounts } from "./runs.ts";

export const RunStatusChanged = model(
  "RunStatusChanged",
  z.object({
    type: z.literal("run.status_changed"),
    run_id: z.int(),
    status: RunStatus,
    progress: RunProgress,
    failure_reason: z.string().nullable().optional(),
  }),
);

export const RunProgressEvent = model(
  "RunProgressEvent",
  z.object({ type: z.literal("run.progress"), run_id: z.int(), progress: RunProgress }),
);

export const QueryUpdated = model(
  "QueryUpdated",
  z.object({
    type: z.literal("query.updated"),
    run_id: z.int(),
    query_log_id: z.int(),
    source: z.string(),
    status: QueryStatus,
    reason_code: ReasonCode.nullable(),
    result_count: z.int().nullable(),
    reason_detail: z.string().nullable().optional(),
    attempts: z.int().optional(),
    last_ran_at: nullableDatetime().optional(),
    next_attempt_at: nullableDatetime().optional(),
    progress: RunProgress.optional(),
  }),
);

export const SnapshotUpdated = model(
  "SnapshotUpdated",
  z.object({
    type: z.literal("run.snapshot_updated"),
    run_id: z.int(),
    seq: z.int(),
    trigger: SnapshotTrigger,
    request_id: z.uuid().nullable().optional(),
    counts: SnapshotCounts,
  }),
);

export const HumanTaskEvent = model(
  "HumanTaskEvent",
  z.object({
    type: z.enum([
      "human_task.opened", "human_task.claimed", "human_task.released", "human_task.resolved", "human_task.expired",
    ]),
    task_id: z.int(),
    kind: HumanTaskKind,
    run_id: z.int().nullable().optional(),
    browser_profile_id: z.int().nullable().optional(),
    supplier_id: z.int().nullable().optional(),
    expires_at: nullableDatetime().optional(),
  }),
);

export const ProfileEvent = model(
  "ProfileEvent",
  z.object({
    type: z.enum(["profile.status_changed", "profile.session_checked", "profile.lease_changed"]),
    profile_id: z.int(),
    status: ProfileStatus,
    run_id: z.int().nullable().optional(),
    query_log_id: z.int().nullable().optional(),
    checked_at: nullableDatetime().optional(),
  }),
);

export const ProxyProbeResult = model(
  "ProxyProbeResult",
  z.object({
    type: z.literal("proxy.probe_result"),
    proxy_id: z.int(),
    status: ProxyStatus,
    exit_ip: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    latency_ms: z.int().nullable().optional(),
    error: z.string().nullable().optional(),
  }),
);

export const HostStatusChanged = model(
  "HostStatusChanged",
  z.object({
    type: z.literal("host.status_changed"),
    host_id: z.string(),
    status: HostStatus,
    running: z.int(),
    capacity: z.int(),
  }),
);

export const SourceHealthEvent = model(
  "SourceHealthEvent",
  z.object({
    type: z.enum(["source.degraded", "source.recovered"]),
    key: z.string(),
    state: CircuitState,
    open_until: nullableDatetime().optional(),
    reason: z.string().nullable().optional(),
  }),
);

export const ExportEvent = model(
  "ExportEvent",
  z.object({
    type: z.enum(["export.ready", "export.failed"]),
    export_id: z.int(),
    run_id: z.int(),
    download_url: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
  }),
);

export const BudgetEvent = model(
  "BudgetEvent",
  z.object({
    type: z.enum(["budget.warning", "budget.exceeded"]),
    scope: z.enum(["run", "month"]),
    service: z.string(),
    used_usd: z.number(),
    limit_usd: z.number(),
  }),
);

export const SseEventData = model(
  "SseEventData",
  z.discriminatedUnion("type", [
    RunStatusChanged,
    RunProgressEvent,
    QueryUpdated,
    SnapshotUpdated,
    HumanTaskEvent,
    ProfileEvent,
    ProxyProbeResult,
    HostStatusChanged,
    SourceHealthEvent,
    ExportEvent,
    BudgetEvent,
  ]),
  "JSON in the `data:` field of each SSE message; the `event:` field equals `type`.",
);

export type SseEventData = z.infer<typeof SseEventData>;
