import type { InfiniteData, QueryClient } from "@tanstack/react-query";

import type { QueryLogPage, RunDetail, RunListPage, RunProgress, RunStatus, SseEventData } from "@/api/types";
import { runKeys } from "@/features/runs/keys";
import { formatUsd } from "@/lib/format";

import { applyHostEvent, applyHumanTaskEvent, applyProfileEvent } from "./apply-browser-event";

export interface EventNotice {
  level: "success" | "info" | "warning" | "error";
  title: string;
  description?: string;
  downloadUrl?: string | null;
  /** Same id → sonner replaces instead of stacking (e.g. one toast per task). */
  id?: string;
}

interface RunPatch {
  status?: RunStatus;
  progress?: RunProgress;
  failure_reason?: string | null;
}

const TERMINAL: ReadonlySet<RunStatus> = new Set(["completed", "completed_with_pending", "failed", "cancelled"]);

function patchRun<T extends { id: number }>(run: T, runId: number, patch: RunPatch): T {
  if (run.id !== runId) return run;
  const next: T = { ...run };
  if (patch.status) Object.assign(next, { status: patch.status });
  if (patch.progress) Object.assign(next, { progress: patch.progress });
  if (patch.failure_reason !== undefined && "failure_reason" in run) {
    Object.assign(next, { failure_reason: patch.failure_reason });
  }
  return next;
}

/** Immutably merge status/progress into the run detail and every cached run list page. */
function updateRunCaches(client: QueryClient, runId: number, patch: RunPatch): void {
  client.setQueryData<RunDetail>(runKeys.detail(runId), (old) => (old ? patchRun(old, runId, patch) : old));
  client.setQueriesData<RunListPage>({ queryKey: runKeys.lists() }, (old) =>
    old ? { ...old, items: old.items.map((run) => patchRun(run, runId, patch)) } : old,
  );
}

function applyQueryUpdated(client: QueryClient, event: Extract<SseEventData, { type: "query.updated" }>): void {
  client.setQueriesData<InfiniteData<QueryLogPage>>({ queryKey: runKeys.queriesRoot(event.run_id) }, (old) => {
    if (!old) return old;
    const pages = old.pages.map((page) => ({
      ...page,
      items: page.items.map((item) =>
        item.id === event.query_log_id
          ? { ...item, status: event.status, reason_code: event.reason_code, result_count: event.result_count,
            ...(event.reason_detail !== undefined && { reason_detail: event.reason_detail }),
            ...(event.attempts !== undefined && { attempts: event.attempts }),
            ...(event.last_ran_at !== undefined && { last_ran_at: event.last_ran_at }),
            ...(event.next_attempt_at !== undefined && { next_attempt_at: event.next_attempt_at }) }
          : item,
      ),
    }));
    return { ...old, pages };
  });
  // The small SSE event does not contain the persisted per-URL failure log.
  void client.invalidateQueries({ queryKey: runKeys.queriesRoot(event.run_id) });
  if (event.progress) updateRunCaches(client, event.run_id, { progress: event.progress });
  else void client.invalidateQueries({ queryKey: runKeys.detail(event.run_id) });
}

function applySnapshot(client: QueryClient, event: Extract<SseEventData, { type: "run.snapshot_updated" }>): void {
  const runId = event.run_id;
  client.setQueryData<RunDetail>(runKeys.detail(runId), (old) =>
    old ? { ...old, progress: { ...old.progress, snapshot_seq: event.seq, shortlist: event.counts.shortlist, suppliers: event.counts.suppliers } } : old,
  );
  void client.invalidateQueries({ queryKey: runKeys.suppliersRoot(runId) });
  void client.invalidateQueries({ queryKey: runKeys.snapshots(runId) });
  void client.invalidateQueries({ queryKey: ["run", runId, "supplier"] });
}

const SERVICE_LABELS: Readonly<Record<string, string>> = { serp: "tìm kiếm (Baidu/Bing/爱采购)", llm: "LLM" };

function budgetNotice(event: Extract<SseEventData, { type: "budget.warning" | "budget.exceeded" }>): EventNotice {
  const scope = event.scope === "run" ? "lần chạy" : "tháng";
  const exceeded = event.type === "budget.exceeded";
  return {
    level: exceeded ? "error" : "warning",
    title: `${exceeded ? "Đã chạm trần" : "Sắp hết"} ngân sách ${SERVICE_LABELS[event.service.split(":")[0]!] ?? event.service}`,
    description: exceeded
      ? `Ngân sách ${scope}: đã dùng ${formatUsd(event.used_usd)} / ${formatUsd(event.limit_usd)}. Truy vấn chưa gửi được bỏ qua; kết quả đã có vẫn được xử lý.`
      : `Ngân sách ${scope}: đã dùng ${formatUsd(event.used_usd)} / ${formatUsd(event.limit_usd)}.`,
  };
}

/**
 * Apply one SSE event to the TanStack Query cache. Returns a notice the caller may toast.
 * Pure with respect to the UI: no toasts or navigation happen here.
 */
export function applyEvent(client: QueryClient, event: SseEventData): EventNotice | null {
  switch (event.type) {
    case "run.status_changed":
      updateRunCaches(client, event.run_id, { status: event.status, progress: event.progress, failure_reason: event.failure_reason });
      if (TERMINAL.has(event.status)) {
        void client.invalidateQueries({ queryKey: runKeys.detail(event.run_id) });
        void client.invalidateQueries({ queryKey: runKeys.queriesRoot(event.run_id) });
      }
      return null;
    case "run.progress":
      updateRunCaches(client, event.run_id, { progress: event.progress });
      return null;
    case "query.updated":
      applyQueryUpdated(client, event);
      return null;
    case "run.snapshot_updated":
      applySnapshot(client, event);
      return null;
    case "export.ready":
    case "export.failed":
      void client.invalidateQueries({ queryKey: runKeys.exports(event.run_id) });
      return event.type === "export.ready"
        ? { level: "success", title: "File xuất đã sẵn sàng", description: `Lần chạy #${event.run_id}`, downloadUrl: event.download_url ?? null }
        : { level: "error", title: "Xuất file thất bại", description: event.error ?? `Lần chạy #${event.run_id}` };
    case "budget.warning":
    case "budget.exceeded":
      return budgetNotice(event);
    case "source.degraded":
    case "source.recovered":
      void client.invalidateQueries({ queryKey: ["sources", "health"] });
      return event.type === "source.degraded"
        ? { level: "warning", title: `Nguồn ${event.key} đang tạm ngắt`, description: event.reason ?? undefined }
        : { level: "info", title: `Nguồn ${event.key} đã hoạt động lại` };
    case "human_task.opened":
    case "human_task.claimed":
    case "human_task.released":
    case "human_task.resolved":
    case "human_task.expired":
      return applyHumanTaskEvent(client, event);
    case "profile.status_changed":
    case "profile.session_checked":
    case "profile.lease_changed":
      applyProfileEvent(client, event);
      return null;
    case "host.status_changed":
      applyHostEvent(client, event);
      return null;
    default:
      return null;
  }
}
