import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { ExportCreate, RunDetail } from "@/api/types";
import { errorMessage } from "@/components/common/errors";

import { runKeys } from "../keys";
import { isActiveRun } from "../progress";

const EXPORT_POLL_MS = 3_000;

export function useRun(runId: number) {
  return useQuery({
    queryKey: runKeys.detail(runId),
    queryFn: async () => unwrap(await api.GET("/api/v1/runs/{run_id}", { params: { path: { run_id: runId } } })),
    // Also recover after a missed SSE frame/reconnect or while a browser request is slow.
    refetchInterval: (query) => query.state.data && isActiveRun(query.state.data.status) ? 5_000 : false,
  });
}

type SimpleAction = "cancel" | "archive" | "retry-blocked";

const ACTION_COPY: Record<SimpleAction, string> = {
  cancel: "Đã hủy lần chạy.",
  archive: "Đã lưu trữ lần chạy.",
  "retry-blocked": "Đã xếp lại các truy vấn bị chặn.",
};

async function callAction(runId: number, action: SimpleAction): Promise<RunDetail | null> {
  const path = { params: { path: { run_id: runId } } };
  if (action === "cancel") return unwrap(await api.POST("/api/v1/runs/{run_id}/cancel", path));
  if (action === "archive") return unwrap(await api.POST("/api/v1/runs/{run_id}/archive", path));
  unwrap(await api.POST("/api/v1/runs/{run_id}/retry-blocked", path));
  return null;
}

export function useRunAction(runId: number, action: SimpleAction) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => callAction(runId, action),
    onSuccess: (run) => {
      if (run) client.setQueryData(runKeys.detail(runId), run);
      void client.invalidateQueries({ queryKey: runKeys.lists() });
      if (action === "retry-blocked") void client.invalidateQueries({ queryKey: runKeys.queriesRoot(runId) });
      toast.success(ACTION_COPY[action]);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}

export function useRecompute(runId: number) {
  return useMutation({
    mutationFn: async (overrides: Record<string, number>) =>
      unwrap(await api.POST("/api/v1/runs/{run_id}/recompute", {
        params: { path: { run_id: runId } },
        body: { config_overrides: overrides },
      })),
    onSuccess: () => toast.success("Đã gửi yêu cầu tính lại", { description: "Kết quả mới sẽ xuất hiện như một snapshot mới." }),
    onError: (error) => toast.error(errorMessage(error)),
  });
}

export function useSnapshots(runId: number, pollUntilReady = false) {
  return useQuery({
    queryKey: runKeys.snapshots(runId),
    queryFn: async () => unwrap(await api.GET("/api/v1/runs/{run_id}/snapshots", { params: { path: { run_id: runId } } })),
    refetchInterval: query => pollUntilReady && !query.state.data?.length ? 3_000 : false,
  });
}

export function useExports(runId: number) {
  return useQuery({
    queryKey: runKeys.exports(runId),
    queryFn: async () => unwrap(await api.GET("/api/v1/runs/{run_id}/exports", { params: { path: { run_id: runId } } })),
    // SSE export.ready normally refreshes this; polling is the fallback while something is pending.
    refetchInterval: (query) => (query.state.data?.some((item) => item.status === "pending") ? EXPORT_POLL_MS : false),
  });
}

export function useCreateExport(runId: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: ExportCreate) =>
      unwrap(await api.POST("/api/v1/runs/{run_id}/exports", { params: { path: { run_id: runId } }, body })),
    onSuccess: () => {
      toast.info("Đang tạo file xuất", { description: "Bạn sẽ nhận thông báo khi file sẵn sàng." });
      void client.invalidateQueries({ queryKey: runKeys.exports(runId) });
    },
    onError: (error) => {
      toast.error(errorMessage(error));
      // QUALITY_GATE_BLOCKED: the gate changed since it was shown — show the reason field.
      void client.invalidateQueries({ queryKey: runKeys.qualityGate(runId) });
    },
  });
}

/** Download with bearer/refresh support; works for local storage and private MinIO endpoints. */
/** Saves bytes fetched through the authenticated client (a plain link would lack the bearer token). */
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = filename; document.body.appendChild(anchor);
  anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function useDownloadExport() {
  return useMutation({
    mutationFn: async ({ id, filename }: { id: number; filename: string }) => {
      saveBlob(unwrap(await api.GET("/api/v1/exports/{export_id}/download", { params: { path: { export_id: id } }, parseAs: "blob" })), filename);
    },
    onError: error => toast.error(errorMessage(error)),
  });
}

/** One merged file for runs picked in the list: one row per supplier across them. */
export function useDownloadCombinedExport() {
  return useMutation({
    mutationFn: async (runIds: readonly number[]) => {
      const blob = unwrap(await api.GET("/api/v1/runs/consolidated", { params: { query: { run_ids: runIds.join(",") } }, parseAs: "blob" }));
      saveBlob(blob, `nguon-tim-duoc-run-${runIds.join("-")}.xlsx`);
    },
    onError: error => toast.error(errorMessage(error)),
  });
}

/** The merged file of an Excel batch: one row per supplier across its runs. */
export function useDownloadBatchExport() {
  return useMutation({
    mutationFn: async ({ batchId, name }: { batchId: string; name?: string | null }) => {
      const blob = unwrap(await api.GET("/api/v1/runs/excel-batch/{batch_id}/consolidated", { params: { path: { batch_id: batchId } }, parseAs: "blob" }));
      const label = name?.replace(/\.xlsx$/i, "").replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 40);
      saveBlob(blob, `nguon-tim-duoc-${label ? `${label}-` : ""}${batchId.slice(0, 8)}.xlsx`);
    },
    onError: error => toast.error(errorMessage(error)),
  });
}
