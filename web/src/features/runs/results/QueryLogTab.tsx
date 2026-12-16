import { ApifyResultsPanel } from "./ApifyResultsPanel";
import { getRouteApi } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { Fragment, useState } from "react";

import type { Meta, QueryAttempt, QueryLogItem } from "@/api/types";
import { FilterSelect } from "@/components/common/FilterSelect";
import { LoadMore } from "@/components/common/LoadMore";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { SafeExternalLink } from "@/components/common/SafeExternalLink";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime, formatInt } from "@/lib/format";
import { QUERY_STATUS_TONE } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { labelOf, useMeta } from "@/meta/useMeta";

import type { RunDetailSearch } from "../detail/search";
import { SkippedUrls } from "./SkippedUrls";
import { useQueryLog } from "./useResults";

const routeApi = getRouteApi("/_auth/runs/$runId");

export function QueryLogTab({ runId }: { runId: number }) {
  const search = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const { data: meta } = useMeta();
  const query = useQueryLog(runId, { source: search.qsource, status: search.qstatus });
  const update = (patch: Partial<RunDetailSearch>) => void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true });
  const statusOptions = Object.keys(meta?.labels.query_status ?? {}).map((key) => ({ value: key, label: labelOf(meta, "query_status", key) }));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3">
        <FilterSelect label="Nguồn" value={search.qsource} onChange={(qsource) => update({ qsource })}
          options={(meta?.sources ?? []).map((s) => ({ value: s.key, label: s.label }))} />
        <FilterSelect label="Trạng thái" value={search.qstatus} options={statusOptions}
          onChange={(qstatus) => update({ qstatus: qstatus as RunDetailSearch["qstatus"] })} />
      </div>
      <ApifyResultsPanel runId={runId} />
      {query.isPending ? <LoadingRows /> : query.isError ? (
        <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <QueryLogResults pages={query.data.pages} meta={meta} hasNext={query.hasNextPage}
          isFetching={query.isFetchingNextPage} onLoad={() => void query.fetchNextPage()} />
      )}
    </div>
  );
}

interface QueryLogResultsProps {
  pages: Array<{ items: QueryLogItem[]; total: number }>;
  meta: Meta | undefined;
  hasNext: boolean;
  isFetching: boolean;
  onLoad: () => void;
}

function QueryLogResults({ pages, meta, hasNext, isFetching, onLoad }: QueryLogResultsProps) {
  const items = pages.flatMap((p) => p.items);
  if (items.length === 0) return <EmptyState title="Chưa có truy vấn nào" description="Truy vấn sẽ xuất hiện khi lần chạy bắt đầu tìm kiếm." />;
  return (
    <div className="space-y-2">
      <SkippedUrls items={items.flatMap((item) => item.skipped_urls ?? [])} meta={meta} />
      <QueryTable items={items} meta={meta} />
      <LoadMore shown={items.length} total={pages[0]?.total ?? 0} hasNext={hasNext} isFetching={isFetching} onLoad={onLoad} noun="truy vấn" />
    </div>
  );
}

function QueryTable({ items, meta }: { items: QueryLogItem[]; meta: Meta | undefined }) {
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const toggle = (id: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const sourceLabel = (key: string) => meta?.sources.find((s) => s.key === key)?.label ?? key;

  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">Nhật ký truy vấn tìm kiếm</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="w-10"><span className="sr-only">Mở rộng</span></TableHead>
            <TableHead scope="col" className="min-w-56">Truy vấn</TableHead>
            <TableHead scope="col">Nguồn</TableHead>
            <TableHead scope="col">Trạng thái</TableHead>
            <TableHead scope="col">Lý do</TableHead>
            <TableHead scope="col" className="text-right">Lượt xử lý</TableHead>
            <TableHead scope="col" className="text-right">Kết quả</TableHead>
            <TableHead scope="col">Chạy lúc</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => {
            const open = expanded.has(item.id);
            const canExpand = (item.attempt_log?.length ?? 0) > 0;
            return (
              <Fragment key={item.id}>
                <TableRow>
                  <TableCell>
                    {canExpand && (
                      <button type="button" onClick={() => toggle(item.id)} aria-expanded={open} aria-controls={`attempts-${item.id}`}
                        className="grid size-7 place-items-center rounded hover:bg-muted">
                        <ChevronRightIcon aria-hidden className={cn("size-4 transition-transform", open && "rotate-90")} />
                        <span className="sr-only">Các lần thử của truy vấn {item.query_text}</span>
                      </button>
                    )}
                  </TableCell>
                  <TableCell className="max-w-80 font-medium whitespace-normal" lang="zh">{item.query_text}
                    {item.work?.current_url && <p className="mt-1 break-all text-xs font-normal"><SafeExternalLink href={item.work.current_url} /></p>}
                    {item.work?.parent_url && <p className="mt-1 text-xs font-normal text-muted-foreground">Đi từ: <SafeExternalLink href={item.work.parent_url} /></p>}
                    {item.work?.matched_text && <p className="mt-1 line-clamp-3 text-xs font-normal text-muted-foreground">Bằng chứng dẫn tới URL: {item.work.matched_text}</p>}
                  </TableCell>
                  <TableCell>{sourceLabel(item.source)}</TableCell>
                  <TableCell><StatusBadge tone={QUERY_STATUS_TONE[item.status] ?? "neutral"}>{labelOf(meta, "query_status", item.status)}</StatusBadge></TableCell>
                  <TableCell className="max-w-64 whitespace-normal text-sm">
                    {item.reason_code ? labelOf(meta, "reason_code", item.reason_code) : "—"}
                    {item.reason_detail && <p className="text-xs text-muted-foreground">{item.reason_detail}</p>}
                  </TableCell>
                  <TableCell className="tabular text-right">{formatInt(item.attempts)}
                    {item.work && <p className="whitespace-nowrap text-xs text-muted-foreground">{formatInt(item.work.page_visits)} lần đọc trang · {formatInt(item.work.wait_count)} lượt chờ</p>}
                  </TableCell>
                  <TableCell className="tabular text-right">{item.result_count === null ? "—" : formatInt(item.result_count)}</TableCell>
                  <TableCell className="tabular whitespace-nowrap">{formatDateTime(item.last_ran_at)}</TableCell>
                </TableRow>
                {open && item.attempt_log && (
                  <TableRow id={`attempts-${item.id}`} className="bg-muted/40 hover:bg-muted/40">
                    <TableCell />
                    <TableCell colSpan={7} className="whitespace-normal"><Attempts attempts={item.attempt_log} meta={meta} /></TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function Attempts({ attempts, meta }: { attempts: QueryAttempt[]; meta: Meta | undefined }) {
  return (
    <ol className="space-y-1.5 py-1 text-sm">
      {attempts.map((a) => (
        <li key={a.attempt_no} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="tabular w-14 text-xs text-muted-foreground">Lần {a.attempt_no}</span>
          <StatusBadge tone={QUERY_STATUS_TONE[a.status] ?? "neutral"}>{labelOf(meta, "query_status", a.status)}</StatusBadge>
          {a.reason_code && <span>{labelOf(meta, "reason_code", a.reason_code)}</span>}
          {a.reason_detail && <span className="text-muted-foreground">{a.reason_detail}</span>}
          <span className="tabular text-xs text-muted-foreground">{formatDateTime(a.started_at)}{a.egress ? ` · qua ${a.egress}` : ""}</span>
        </li>
      ))}
    </ol>
  );
}
