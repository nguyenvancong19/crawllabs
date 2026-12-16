import { DownloadIcon, FileSpreadsheetIcon, RefreshCwIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import type { ExportCreate, ExportListItem, Meta } from "@/api/types";
import { useHasRole } from "@/auth/RequireRole";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";
import { EXPORT_STATUS_TONE } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { labelOf, useMeta } from "@/meta/useMeta";

import { BatchExportButton } from "./BatchExportButton";
import { MIN_OVERRIDE_CHARS, QualityGatePanel, useQualityGate } from "./QualityGatePanel";
import { useCreateExport, useDownloadExport, useExports, useRecompute, useSnapshots } from "../detail/useRunDetail";

export function ExportsTab({ runId, latestSeq, batch }: { runId: number; latestSeq: number | null; batch?: { id: string; name?: string | null } }) {
  const canExport = useHasRole("operator");
  const exports = useExports(runId);
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <div className="space-y-4">
        {canExport ? <CreateExportForm runId={runId} latestSeq={latestSeq} /> : (
          <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">Cần vai trò Vận hành để tạo file xuất.</p>
        )}
        {batch && (
          <section aria-labelledby="batch-export-title" className="space-y-2 rounded-xl border bg-card p-4">
            <h2 id="batch-export-title" className="text-base font-semibold">Cả đợt{batch.name ? ` “${batch.name}”` : ""}</h2>
            <p className="text-xs text-muted-foreground">Mỗi nhà cung cấp một dòng, gộp trùng giữa các brand của đợt, có cột “Đã biết / Chưa biết” để Bên A điền.</p>
            <BatchExportButton batchId={batch.id} name={batch.name} className="w-full" />
          </section>
        )}
      </div>
      <section aria-labelledby="exports-title" className="min-w-0 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 id="exports-title" className="text-base font-semibold">File đã xuất</h2>
          <Button variant="ghost" size="sm" onClick={() => void exports.refetch()} disabled={exports.isFetching}>
            <RefreshCwIcon aria-hidden className={cn(exports.isFetching && "animate-spin")} /> Làm mới
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">File được tải qua phiên đăng nhập của bạn. Nếu đang tạo, trạng thái sẽ tự cập nhật.</p>
        {exports.isPending ? <LoadingRows rows={2} /> : exports.isError ? (
          <ErrorState message={exports.error.message} onRetry={() => void exports.refetch()} />
        ) : exports.data.length === 0 ? (
          <EmptyState title="Chưa xuất file nào" />
        ) : <ExportsTable items={exports.data} runId={runId} />}
      </section>
    </div>
  );
}

function Choice<T extends string>({ legend, name, value, options, onChange }: {
  legend: string; name: string; value: T; options: Array<{ value: T; title: string; body?: ReactNode }>; onChange: (value: T) => void;
}) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className={cn(
          "flex cursor-pointer gap-2 rounded-lg border p-2.5 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50",
          value === option.value && "border-primary bg-accent",
        )}>
          <input type="radio" name={name} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className="mt-0.5 accent-[var(--primary)]" />
          <span>
            <span className="block font-medium">{option.title}</span>
            {option.body && <span className="block text-xs text-muted-foreground">{option.body}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function CreateExportForm({ runId, latestSeq }: { runId: number; latestSeq: number | null }) {
  const create = useCreateExport(runId);
  const prepare = useRecompute(runId);
  const [prepareRequested, setPrepareRequested] = useState(false);
  const snapshots = useSnapshots(runId, prepareRequested);
  const availableSeq = latestSeq ?? snapshots.data?.[0]?.seq ?? null;
  const [format, setFormat] = useState<ExportCreate["format"]>("xlsx");
  const [linkMode, setLinkMode] = useState<ExportCreate["link_mode"]>("ui");
  const [overrideReason, setOverrideReason] = useState("");
  const gate = useQualityGate(runId, availableSeq);
  const blocked = gate.data?.verdict === "block";
  const reason = overrideReason.trim();
  const disabled = availableSeq === null;
  const needsReason = blocked && reason.length < MIN_OVERRIDE_CHARS;

  return (
    <form className="space-y-4 rounded-xl border bg-card p-4" onSubmit={(event) => {
      event.preventDefault();
      create.mutate({ format, link_mode: linkMode, snapshot: null, ...(blocked && { quality_override_reason: reason }) });
    }}>
      <h2 className="flex items-center gap-2 text-base font-semibold"><FileSpreadsheetIcon aria-hidden className="size-4" />Xuất file mới</h2>
      <Choice legend="Định dạng" name="format" value={format} onChange={setFormat}
        options={[{ value: "xlsx", title: "Excel (.xlsx)", body: "Có định dạng, nhiều sheet." }, { value: "csv", title: "CSV (.zip)", body: "Mỗi bảng một file CSV, đóng gói ZIP." }]} />
      <Choice legend="Link bằng chứng trong file" name="link_mode" value={linkMode} onChange={setLinkMode}
        options={[
          { value: "ui", title: "Mở qua ứng dụng", body: "Người xem cần đăng nhập. An toàn hơn." },
          { value: "signed", title: "Link ký sẵn", body: "Mở được không cần đăng nhập, có hạn dùng." },
        ]} />
      <p className="text-xs text-muted-foreground">
        {disabled ? prepareRequested ? "Đang chuẩn bị dữ liệu để xuất…" : "Chưa có snapshot nào để xuất." : `Dùng snapshot mới nhất (#${availableSeq}).`}
      </p>
      {disabled && <Button type="button" variant="outline" className="w-full" disabled={prepare.isPending || prepareRequested} onClick={() => prepare.mutate({}, { onSuccess: () => { setPrepareRequested(true); void snapshots.refetch(); } })}>
        {prepare.isPending && <Spinner />} Chuẩn bị dữ liệu để xuất
      </Button>}
      {!disabled && <QualityGatePanel gate={gate.data} loading={gate.isPending} failed={gate.isError} reason={overrideReason} onReason={setOverrideReason} />}
      <Button type="submit" className="w-full" variant={blocked ? "outline" : "default"} disabled={disabled || create.isPending || needsReason}>
        {create.isPending && <Spinner />} {blocked ? "Vẫn tạo file (bản nội bộ)" : "Tạo file"}
      </Button>
    </form>
  );
}

function DownloadCell({ item, meta }: { item: ExportListItem; meta: Meta | undefined }) {
  const download = useDownloadExport();
  if (item.status === "pending") return <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Spinner />Đang tạo…</span>;
  if (item.status !== "ready") return <span className="text-muted-foreground">—</span>;
  return (
    <Button variant="ghost" size="sm" disabled={download.isPending} onClick={() => download.mutate({ id: item.export_id, filename: `sourcing-snapshot${item.snapshot_seq}-${item.export_id}.${item.format === "xlsx" ? "xlsx" : "zip"}` })}>
      <DownloadIcon aria-hidden className="size-4" /> Tải {item.format.toUpperCase()}
      <span className="sr-only">(file #{item.export_id}, {labelOf(meta, "export_status", item.status)})</span>
    </Button>
  );
}

function ExportsTable({ items, runId }: { items: ExportListItem[]; runId: number }) {
  const { data: meta } = useMeta();
  const retry = useCreateExport(runId);
  return (
    <div className="overflow-x-auto rounded-xl border bg-card" aria-live="polite">
      <Table>
        <caption className="sr-only">Danh sách file xuất</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">File</TableHead>
            <TableHead scope="col" className="text-right">Snapshot</TableHead>
            <TableHead scope="col">Link</TableHead>
            <TableHead scope="col">Trạng thái</TableHead>
            <TableHead scope="col">Tạo lúc</TableHead>
            <TableHead scope="col"><span className="sr-only">Tải xuống</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow key={item.export_id}>
              <TableCell className="font-medium">#{item.export_id} · {item.format.toUpperCase()}</TableCell>
              <TableCell className="tabular text-right">#{item.snapshot_seq}</TableCell>
              <TableCell>{item.link_mode === "signed" ? "Ký sẵn" : "Qua ứng dụng"}</TableCell>
              <TableCell><StatusBadge tone={EXPORT_STATUS_TONE[item.status] ?? "neutral"}>{labelOf(meta, "export_status", item.status)}</StatusBadge>
                {item.error && <p className="max-w-80 whitespace-normal text-xs text-destructive">{item.error}</p>}
                {item.status === "failed" && <Button variant="outline" size="sm" disabled={retry.isPending} onClick={() => retry.mutate({ snapshot: item.snapshot_seq, format: item.format, link_mode: item.link_mode })}>Tạo lại file #{item.export_id}</Button>}
              </TableCell>
              <TableCell className="tabular whitespace-nowrap">{formatDateTime(item.created_at)}{item.created_by ? <span className="block text-xs text-muted-foreground">{item.created_by}</span> : null}</TableCell>
              <TableCell><DownloadCell item={item} meta={meta} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
