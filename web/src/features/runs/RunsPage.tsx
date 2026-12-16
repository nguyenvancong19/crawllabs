import { runCostLabel } from "@/features/runs/progress";
import { Link } from "@tanstack/react-router";
import { FileSpreadsheetIcon, InboxIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import type { RunListItem } from "@/api/types";
import { RequireRole } from "@/auth/RequireRole";
import { LiveIndicator } from "@/components/common/LiveIndicator";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatInt, formatUsd } from "@/lib/format";
import { RUN_STATUS_TONE, TONE_CLASS } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { labelOf, useMeta } from "@/meta/useMeta";

import { useRunEvents } from "../events/useRunEvents";
import { useDownloadCombinedExport } from "./detail/useRunDetail";
import { completionRatio } from "./progress";
import { useRuns } from "./useRuns";

export function RunsPage() {
  const runs = useRuns();
  const hasActive = runs.data?.items.some((run) => run.status === "running" || run.status === "queued") ?? false;
  const live = useRunEvents({ enabled: hasActive });
  return (
    <div className="space-y-6">
      <PageHeader
        title="Lần chạy"
        description="Mỗi lần chạy tìm và chấm điểm nhà cung cấp cho một bộ brand · thành phố · loại hình."
        actions={
          <RequireRole role="operator">
            <Button asChild><Link to="/runs/new"><PlusIcon aria-hidden /> Tạo lần chạy</Link></Button>
          </RequireRole>
        }
      />
      {hasActive && <LiveIndicator status={live} />}
      <RunsContent query={runs} />
    </div>
  );
}

function QueryProgress({ run }: { run: RunListItem }) {
  const q = run.progress.queries;
  const ratio = completionRatio(q);
  return (
    <div className="flex items-center justify-end gap-2">
      <span aria-hidden className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-muted md:block">
        <span className="block h-full origin-left rounded-full bg-primary" style={{ transform: `scaleX(${ratio})` }} />
      </span>
      <span>{formatInt(q.ok)}/{formatInt(q.total)}</span>
    </div>
  );
}

function RunsContent({ query }: { query: ReturnType<typeof useRuns> }) {
  if (query.isPending) return <LoadingRows />;
  if (query.isError) return <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />;
  if (query.data.items.length === 0) {
    return <EmptyState title="Chưa có lần chạy nào" description="Tạo lần chạy đầu tiên để bắt đầu tìm nhà cung cấp." />;
  }
  const { items, total } = query.data;
  return (
    <div className="space-y-2">
      <RunsTable runs={items} />
      {total > items.length && (
        <p className="text-center text-sm text-muted-foreground">Hiển thị {items.length}/{total} lần chạy</p>
      )}
    </div>
  );
}

/** Up to this many runs merge into one file (the API's limit). */
const MAX_COMBINED_RUNS = 50;

function CombineBar({ selected, onClear }: { selected: readonly number[]; onClear: () => void }) {
  const download = useDownloadCombinedExport();
  if (selected.length === 0) {
    return <p className="text-xs text-muted-foreground">Chọn các lần chạy để xuất chung một file: mỗi nhà cung cấp một dòng, gộp trùng giữa các lần chạy.</p>;
  }
  return (
    <div role="region" aria-label="Xuất file tổng hợp" className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
      <span>Đã chọn {formatInt(selected.length)} lần chạy</span>
      <Button size="sm" disabled={download.isPending} onClick={() => download.mutate([...selected].sort((a, b) => a - b))}>
        {download.isPending ? <Spinner /> : <FileSpreadsheetIcon aria-hidden />} Xuất file tổng hợp
      </Button>
      <Button size="sm" variant="ghost" onClick={onClear}>Bỏ chọn</Button>
    </div>
  );
}

function RunsTable({ runs }: { runs: RunListItem[] }) {
  const { data: meta } = useMeta();
  const [selected, setSelected] = useState<readonly number[]>([]);
  const toggle = (id: number) => setSelected((current) =>
    current.includes(id) ? current.filter((x) => x !== id) : current.length < MAX_COMBINED_RUNS ? [...current, id] : current);
  return (
    <div className="space-y-2">
    <CombineBar selected={selected} onClear={() => setSelected([])} />
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">Danh sách lần chạy</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="w-10"><span className="sr-only">Chọn để xuất chung</span></TableHead>
            <TableHead scope="col" className="sticky left-0 z-10 bg-card">Lần chạy</TableHead>
            <TableHead scope="col">Trạng thái</TableHead>
            <TableHead scope="col" className="text-right">Truy vấn xong</TableHead>
            <TableHead scope="col" className="text-right">Nhà cung cấp</TableHead>
            <TableHead scope="col" className="text-right">Shortlist</TableHead>
            <TableHead scope="col" className="text-right">Chi phí</TableHead>
            <TableHead scope="col">Tạo lúc</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => (
              <TableRow key={run.id} data-state={selected.includes(run.id) ? "selected" : undefined}>
                <TableCell>
                  <input type="checkbox" className="size-4" checked={selected.includes(run.id)} onChange={() => toggle(run.id)}
                    aria-label={`Chọn ${run.label} để xuất chung`} />
                </TableCell>
                <TableCell className="sticky left-0 z-10 bg-card font-medium">
                  <Link to="/runs/$runId" params={{ runId: String(run.id) }} className="hover:text-primary hover:underline">{run.label}</Link>
                  {run.excel_batch && <div className="mt-1 text-xs text-muted-foreground">
                    Dòng {run.excel_batch.row_number}: {run.excel_batch.product} · <Link to="/runs/new" hash={`excel-batch=${run.excel_batch.id}`} className="underline">Xem đợt Excel</Link>
                  </div>}
                  {run.has_open_human_task && (
                    <span className={cn("ml-2 inline-flex items-center gap-1 rounded px-1.5 text-xs", TONE_CLASS.warning)}>
                      <InboxIcon aria-hidden className="size-3.5" /> cần người
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  <StatusBadge tone={RUN_STATUS_TONE[run.status] ?? "neutral"}>{["running", "partial"].includes(run.status) && completionRatio(run.progress.queries) === 1 ? "Xong truy vấn, đang xử lý kết quả" : labelOf(meta, "run_status", run.status)}</StatusBadge>
                </TableCell>
                <TableCell className="tabular text-right"><QueryProgress run={run} /></TableCell>
                <TableCell className="tabular text-right">{formatInt(run.progress.suppliers)}</TableCell>
                <TableCell className="tabular text-right">{formatInt(run.progress.shortlist)}</TableCell>
                <TableCell className="tabular text-right">
                  {runCostLabel(run.progress)}
                  {!!run.progress.reused_queries && <div className="text-xs text-muted-foreground">tiết kiệm ~{formatUsd(run.progress.saved_usd ?? 0)}</div>}
                </TableCell>
                <TableCell className="tabular whitespace-nowrap">{formatDateTime(run.created_at)}</TableCell>
              </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
    </div>
  );
}
