import { Link } from "@tanstack/react-router";
import { AlertTriangleIcon, ArrowLeftIcon, InboxIcon } from "lucide-react";
import { useEffect } from "react";

import type { Meta, RunDetail } from "@/api/types";
import { LiveIndicator } from "@/components/common/LiveIndicator";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { LiveStatus } from "@/features/events/useRunEvents";
import { formatDateTime } from "@/lib/format";
import { RUN_STATUS_TONE, TONE_CLASS } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { labelOf, useMeta } from "@/meta/useMeta";

import { RunActions } from "./RunActions";
import { completionRatio } from "../progress";

function scopeLine(run: RunDetail, meta: Meta | undefined): string[] {
  const brands = run.brand_keys.map((key) => key.startsWith("product:") ? key.slice(8) : meta?.brands.find((b) => b.key === key)?.name_en ?? key).join(", ");
  const city = meta?.cities.find((c) => c.key === run.city_key)?.label ?? run.city_key;
  const types = run.supplier_types.map((t) => labelOf(meta, "supplier_type", t)).join(", ");
  const sources = run.sources.map((key) => meta?.sources.find((s) => s.key === key)?.label ?? key).join(", ");
  return [brands, city, types, sources ? `Nguồn: ${sources}` : "", run.mode === "batch" ? "Theo lô" : "Thời gian thực"].filter(Boolean);
}

export function RunHeader({ run, live }: { run: RunDetail; live: LiveStatus }) {
  const { data: meta } = useMeta();
  useEffect(() => {
    document.title = `${run.label} — AI Supplier Sourcing`;
  }, [run.label]);
  const searchDone = ["running", "partial"].includes(run.status) && completionRatio(run.progress.queries) === 1;
  const times: Array<[string, string | null]> = [["Tạo", run.created_at], ["Bắt đầu", run.started_at], ["Kết thúc", run.finished_at]];

  return (
    <header className="space-y-4">
      <Link to="/runs" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon aria-hidden className="size-4" /> Lần chạy
      </Link>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={RUN_STATUS_TONE[run.status] ?? "neutral"}>{searchDone ? "Xong truy vấn, đang xử lý kết quả" : labelOf(meta, "run_status", run.status)}</StatusBadge>
            {run.archived_at && <StatusBadge tone="neutral">Đã lưu trữ</StatusBadge>}
            {run.has_open_human_task && (
              <Link to="/human-tasks" className={cn("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium", TONE_CLASS.warning)}>
                <InboxIcon aria-hidden className="size-3.5" /> Có việc chờ người
              </Link>
            )}
            <LiveIndicator status={live} className="ml-1" />
          </div>
          <h1 tabIndex={-1} className="text-2xl font-semibold tracking-tight outline-none [overflow-wrap:anywhere]">{run.label}</h1>
          <p className="text-sm text-muted-foreground">{scopeLine(run, meta).join(" · ")}</p>
          <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
            {times.map(([label, value]) => (
              <div key={label} className="flex gap-1">
                <dt className="text-muted-foreground">{label}:</dt>
                <dd className="tabular font-medium">{formatDateTime(value)}</dd>
              </div>
            ))}
          </dl>
        </div>
        <RunActions run={run} />
      </div>
      {run.failure_reason && (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden />
          <AlertTitle>Lý do dừng</AlertTitle>
          <AlertDescription>{labelOf(meta, "reason_code", run.failure_reason)}</AlertDescription>
        </Alert>
      )}
    </header>
  );
}
