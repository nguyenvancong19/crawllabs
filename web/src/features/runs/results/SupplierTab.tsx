import { ApifyResultsPanel } from "./ApifyResultsPanel";
import { getRouteApi } from "@tanstack/react-router";
import { GitMergeIcon } from "lucide-react";

import type { SupplierListItem } from "@/api/types";
import { LoadMore } from "@/components/common/LoadMore";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInt } from "@/lib/format";
import { useMeta } from "@/meta/useMeta";

import type { SupplierFilters as Filters, SupplierList } from "../keys";
import { FollowUpBadge, GroupChip, NewBadge, OutsideBadge, supplierName, RiskCounts, ScoreCell, TypeBadge, VerificationChips } from "./SupplierBits";
import { SupplierFilters } from "./SupplierFilters";
import { useSuppliers } from "./useResults";

const routeApi = getRouteApi("/_auth/runs/$runId");

const CAPTION: Record<SupplierList, string> = {
  short: "Shortlist nhà cung cấp",
  long: "Longlist nhà cung cấp",
  outside: "Nhà cung cấp ngoài khu vực đã chọn",
};

export function SupplierTab({ runId, list }: { runId: number; list: SupplierList }) {
  const search = routeApi.useSearch();
  const filters: Filters = {
    list, q: search.q, type: search.type, flag_level: search.flag, verification: search.verification,
    is_new: search.is_new, sort: search.sort, snapshot: search.snapshot, group: search.group, follow_up: search.follow_up,
  };
  const query = useSuppliers(runId, filters);
  // Lead scoring always reports contact completeness; snapshots scored the legacy way never do.
  const lead = query.data?.pages.some((page) => page.items.some((s) => s.contact_total !== null)) ?? false;

  return (
    <div className="space-y-3">
      <SupplierFilters lead={lead || search.group !== undefined || search.follow_up !== undefined} />
      {list === "outside" && (
        <p className="text-sm text-muted-foreground">
          Địa chỉ, mã vùng trong mã số doanh nghiệp (USCC) hoặc mã vùng điện thoại cho thấy các nhà cung cấp này ở ngoài khu vực đã chọn. Họ không nằm trong
          Shortlist hay Longlist; file Excel có sheet “Ngoài khu vực” riêng. Nhà cung cấp chưa rõ địa chỉ vẫn ở Longlist.
        </p>
      )}
      {search.snapshot && (
        <p className="text-sm text-muted-foreground">Đang xem snapshot #{search.snapshot} (không phải bản mới nhất).</p>
      )}
      {list === "long" && <ApifyResultsPanel runId={runId} />}
      {query.isPending ? <LoadingRows /> : query.isError ? (
        <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />
      ) : (
        <SupplierResults pages={query.data.pages} list={list} lead={lead} hasNext={query.hasNextPage}
          isFetching={query.isFetchingNextPage} onLoad={() => void query.fetchNextPage()} />
      )}
    </div>
  );
}

interface ResultsProps {
  pages: Array<{ items: SupplierListItem[]; total: number }>;
  list: SupplierList;
  lead: boolean;
  hasNext: boolean;
  isFetching: boolean;
  onLoad: () => void;
}

function SupplierResults({ pages, list, lead, hasNext, isFetching, onLoad }: ResultsProps) {
  const items = pages.flatMap((page) => page.items);
  const total = pages[0]?.total ?? 0;
  if (items.length === 0) {
    return list === "outside"
      ? <EmptyState title="Không có nhà cung cấp ngoài khu vực" description="Chưa có nhà cung cấp nào được xác định chắc chắn là ở nơi khác." />
      : <EmptyState title="Chưa có nhà cung cấp phù hợp" description="Kết quả sẽ xuất hiện khi lần chạy thu thập thêm dữ liệu, hoặc thử bỏ bớt bộ lọc." />;
  }
  return (
    <div className="space-y-2">
      <SupplierTable items={items} caption={CAPTION[list]} list={list} lead={lead} />
      <LoadMore shown={items.length} total={total} hasNext={hasNext} isFetching={isFetching} onLoad={onLoad} noun="nhà cung cấp" />
    </div>
  );
}

interface TableProps {
  items: SupplierListItem[];
  caption: string;
  list: SupplierList;
  /** Lead scoring: group and next step, contact completeness under the potential score. */
  lead: boolean;
}

function SupplierTable({ items, caption, list, lead }: TableProps) {
  const { data: meta } = useMeta();
  const navigate = routeApi.useNavigate();
  const open = (supplierId: number) => void navigate({ search: (prev) => ({ ...prev, supplier: supplierId }) });

  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">{caption}</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" className="w-12 text-right">#</TableHead>
            <TableHead scope="col" className="sticky left-0 z-10 min-w-56 bg-card">Nhà cung cấp</TableHead>
            <TableHead scope="col">Loại</TableHead>
            <TableHead scope="col" className="text-right">{lead ? "Tiềm năng · liên hệ" : "Điểm"}</TableHead>
            {lead && <TableHead scope="col">Nhóm / theo dõi</TableHead>}
            <TableHead scope="col">Xác minh</TableHead>
            <TableHead scope="col">Rủi ro</TableHead>
            <TableHead scope="col" className="text-right">Nguồn</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((s) => (
            <TableRow key={s.supplier_id} className="cursor-pointer" onClick={() => open(s.supplier_id)}>
              <TableCell className="tabular text-right text-muted-foreground">{s.shortlist_rank ?? "—"}</TableCell>
              <TableCell className="sticky left-0 z-10 max-w-80 bg-card whitespace-normal">
                <button type="button" className="text-left font-medium text-foreground hover:text-primary hover:underline"
                  onClick={(event) => { event.stopPropagation(); open(s.supplier_id); }}>
                  {supplierName(s)}
                </button>
                <span className="ml-2 inline-flex gap-1 align-middle">
                  {s.is_new && <NewBadge />}
                  {s.brand_status === "unverified" && <span className="text-xs text-amber-700">Chưa xác nhận brand</span>}
                  {list !== "outside" && s.region_status === "outside" && <OutsideBadge />}
                  {s.dedup_conflict && <GitMergeIcon aria-label="Nghi trùng chưa gộp" className="size-3.5 text-[var(--tone-orange-fg)]" />}
                </span>
                {s.legal_name && s.legal_name !== s.name && <span className="block text-xs text-muted-foreground">{s.legal_name}</span>}
              </TableCell>
              <TableCell><TypeBadge meta={meta} type={s.supplier_type} /></TableCell>
              <TableCell>
                <ScoreCell score={s.score_total} />
                {lead && s.contact_total !== null && (
                  <span className="tabular block text-right text-xs text-muted-foreground">liên hệ {formatInt(s.contact_total)}/100</span>
                )}
              </TableCell>
              {lead && (
                <TableCell className="min-w-36 whitespace-normal">
                  <div className="flex flex-wrap items-center gap-1">
                    <GroupChip meta={meta} group={s.priority_group} />
                    <FollowUpBadge meta={meta} followUp={s.follow_up} />
                    {!s.priority_group && <span className="text-xs text-muted-foreground">Chưa đủ dấu hiệu</span>}
                  </div>
                </TableCell>
              )}
              <TableCell className="min-w-40 whitespace-normal"><VerificationChips meta={meta} verification={s.verification} /></TableCell>
              <TableCell><RiskCounts meta={meta} summary={s.risk_summary} /></TableCell>
              <TableCell className="tabular text-right">{formatInt(s.source_count)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
