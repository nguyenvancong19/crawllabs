import { getRouteApi } from "@tanstack/react-router";
import { FlagIcon } from "lucide-react";

import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatInt } from "@/lib/format";
import { SNAPSHOT_TRIGGER_TONE } from "@/lib/tones";
import { labelOf, useMeta } from "@/meta/useMeta";

import { useSnapshots } from "../detail/useRunDetail";

const routeApi = getRouteApi("/_auth/runs/$runId");

export function SnapshotsTab({ runId }: { runId: number }) {
  const { data: meta } = useMeta();
  const query = useSnapshots(runId);
  const search = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const view = (seq: number | undefined, latest: number | undefined) =>
    void navigate({ search: (prev) => ({ ...prev, tab: "short", snapshot: seq === undefined || seq === latest ? undefined : String(seq) }) });

  if (query.isPending) return <LoadingRows rows={3} />;
  if (query.isError) return <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />;
  if (query.data.length === 0) return <EmptyState title="Chưa có snapshot" description="Snapshot được tạo khi có kết quả chấm điểm đầu tiên." />;
  const latest = Math.max(...query.data.map((s) => s.seq));

  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Mỗi snapshot là một bản chốt kết quả. Cập nhật dần trong khi chạy, “Tính lại” tạo snapshot mới, “Chốt kết quả” là bản cuối.
      </p>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <Table>
          <caption className="sr-only">Các snapshot của lần chạy</caption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="text-right">#</TableHead>
              <TableHead scope="col">Kích hoạt bởi</TableHead>
              <TableHead scope="col" className="text-right">NCC</TableHead>
              <TableHead scope="col" className="text-right">Shortlist</TableHead>
              <TableHead scope="col" className="text-right">Mới</TableHead>
              <TableHead scope="col" className="text-right">Nghiêm trọng</TableHead>
              <TableHead scope="col">Thời điểm</TableHead>
              <TableHead scope="col"><span className="sr-only">Thao tác</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.data.map((s) => {
              const current = (search.snapshot ? Number(search.snapshot) : latest) === s.seq;
              return (
                <TableRow key={s.seq} aria-current={current ? "true" : undefined} className={current ? "bg-accent/40" : undefined}>
                  <TableCell className="tabular text-right font-semibold">{s.seq}</TableCell>
                  <TableCell className="space-x-1.5">
                    <StatusBadge tone={SNAPSHOT_TRIGGER_TONE[s.trigger] ?? "neutral"}>{labelOf(meta, "snapshot_trigger", s.trigger)}</StatusBadge>
                    {s.is_final && <span className="inline-flex items-center gap-1 text-xs font-medium"><FlagIcon aria-hidden className="size-3.5" />Bản cuối</span>}
                  </TableCell>
                  <TableCell className="tabular text-right">{formatInt(s.counts.suppliers)}</TableCell>
                  <TableCell className="tabular text-right">{formatInt(s.counts.shortlist)}</TableCell>
                  <TableCell className="tabular text-right">{formatInt(s.counts.new)}</TableCell>
                  <TableCell className="tabular text-right">{formatInt(s.counts.critical)}</TableCell>
                  <TableCell className="tabular whitespace-nowrap">{formatDateTime(s.created_at)}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" onClick={() => view(s.seq, latest)}>
                      Xem shortlist{s.seq === latest ? " (mới nhất)" : ""}
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
