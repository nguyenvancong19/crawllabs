import { getRouteApi, Link } from "@tanstack/react-router";
import { useState } from "react";

import type { BudgetStatus, UsageResponse, UsageRow } from "@/api/types";
import { FilterSelect } from "@/components/common/FilterSelect";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatTile } from "@/components/common/StatTile";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatInt, formatPercent, formatUsd, formatUsdPrecise, formatVnd } from "@/lib/format";
import { cn } from "@/lib/utils";

import { budgetShare, defaultRange, toApiRange } from "./usage-math";
import { useUsage, type GroupBy } from "./useUsage";

const routeApi = getRouteApi("/_auth/usage");

const GROUPS: Array<{ value: GroupBy; label: string }> = [
  { value: "day", label: "Theo ngày" }, { value: "month", label: "Theo tháng" },
  { value: "run", label: "Theo lần chạy" }, { value: "service", label: "Theo dịch vụ" },
];

export function UsagePage() {
  const search = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const [defaults] = useState(() => defaultRange(new Date()));
  const from = search.from ?? defaults.from;
  const to = search.to ?? defaults.to;
  const groupBy = search.group_by ?? "day";
  const range = toApiRange(from, to);
  const usage = useUsage(range, groupBy);

  return (
    <div className="space-y-6">
      <PageHeader title="Chi phí" description="Chi phí SERP và LLM đã ghi nhận, kèm trần ngân sách theo tháng và theo lần chạy." />
      <form className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3" onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void navigate({ search: (prev) => ({ ...prev, from: String(data.get("from")), to: String(data.get("to")) }) });
      }}>
        <div className="grid gap-1">
          <Label htmlFor="usage-from" className="text-xs text-muted-foreground">Từ ngày</Label>
          <Input id="usage-from" name="from" type="date" defaultValue={from} max={to} className="h-8 w-40" key={`f-${from}`} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="usage-to" className="text-xs text-muted-foreground">Đến ngày</Label>
          <Input id="usage-to" name="to" type="date" defaultValue={to} min={from} className="h-8 w-40" key={`t-${to}`} />
        </div>
        <Button type="submit" size="sm" variant="secondary">Áp dụng</Button>
        <FilterSelect label="Nhóm theo" value={groupBy === "day" ? undefined : groupBy} allLabel="Theo ngày" options={GROUPS.slice(1)}
          onChange={(value) => void navigate({ search: (prev) => ({ ...prev, group_by: value as GroupBy | undefined }) })} />
      </form>
      {range === null ? <ErrorState message="Khoảng ngày không hợp lệ: ngày bắt đầu phải trước ngày kết thúc." />
        : <UsageContent query={usage} groupBy={groupBy} />}
    </div>
  );
}

function UsageContent({ query, groupBy }: { query: ReturnType<typeof useUsage>; groupBy: GroupBy }) {
  if (query.isPending) return <LoadingRows />;
  if (query.isError) return <ErrorState message={query.error.message} onRetry={() => void query.refetch()} />;
  return <UsageBody data={query.data} groupBy={groupBy} />;
}

function UsageBody({ data, groupBy }: { data: UsageResponse; groupBy: GroupBy }) {
  const usd = data.totals.cost_usd ?? data.rows.reduce((sum, r) => sum + r.cost_usd, 0);
  const vnd = data.totals.cost_vnd ?? data.rows.reduce((sum, r) => sum + r.cost_vnd, 0);
  return (
    <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-4">
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <StatTile label="Tổng chi phí" value={formatUsd(usd)} emphasis />
          <StatTile label="Quy đổi" value={formatVnd(vnd)} />
          <StatTile label="Số dòng" value={formatInt(data.rows.length)} className="hidden sm:block" />
        </dl>
        {data.rows.length === 0 ? <EmptyState title="Không có chi phí trong khoảng này" /> : <UsageTable rows={data.rows} groupBy={groupBy} />}
      </div>
      <BudgetPanel budgets={data.budget} />
    </div>
  );
}

function UsageTable({ rows, groupBy }: { rows: UsageRow[]; groupBy: GroupBy }) {
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">Chi phí chi tiết</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{groupBy === "run" ? "Lần chạy" : groupBy === "service" ? "Dịch vụ" : "Thời gian"}</TableHead>
            <TableHead scope="col">Dịch vụ</TableHead>
            <TableHead scope="col" className="text-right">Đơn vị</TableHead>
            <TableHead scope="col" className="text-right">USD</TableHead>
            <TableHead scope="col" className="text-right">VND</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, i) => (
            <TableRow key={`${row.bucket}-${row.service}-${i}`}>
              <TableCell className="tabular font-medium">
                {row.run_id ? <Link to="/runs/$runId" params={{ runId: String(row.run_id) }} className="text-primary hover:underline">{row.bucket}</Link> : row.bucket}
              </TableCell>
              <TableCell>{row.service}</TableCell>
              <TableCell className="tabular text-right">{formatInt(row.units)} <span className="text-xs text-muted-foreground">{row.unit_kind}</span></TableCell>
              <TableCell className="tabular text-right">{formatUsdPrecise(row.cost_usd)}</TableCell>
              <TableCell className="tabular text-right">{formatVnd(row.cost_vnd)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

const LEVEL_TEXT = { ok: "text-muted-foreground", warning: "text-[var(--tone-warning-fg)]", exceeded: "text-destructive" } as const;

function BudgetBar({ budget }: { budget: BudgetStatus }) {
  const share = budgetShare(budget);
  const scope = budget.scope === "month" ? "Tháng này" : "Mỗi lần chạy";
  const total = budget.used_usd + budget.reserved_usd;
  return (
    <li className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span><span className="font-semibold">{budget.service}</span> <span className="text-xs text-muted-foreground">· {scope}</span></span>
        <span className={cn("tabular text-xs font-semibold", LEVEL_TEXT[share.level])}>{Number.isFinite(share.ratio) ? formatPercent(share.ratio) : "—"}</span>
      </div>
      <div role="meter" aria-valuemin={0} aria-valuemax={budget.limit_usd} aria-valuenow={total}
        aria-valuetext={`${budget.service} ${scope}: đã dùng ${formatUsd(budget.used_usd)}, giữ chỗ ${formatUsd(budget.reserved_usd)} trên ${formatUsd(budget.limit_usd)}`}
        aria-label={`Ngân sách ${budget.service} ${scope}`} className="flex h-2.5 overflow-hidden rounded-full bg-muted">
        <span className={cn("h-full", share.level === "exceeded" ? "bg-destructive" : share.level === "warning" ? "bg-[var(--tone-warning-fg)]" : "bg-primary")} style={{ width: `${share.usedPct}%` }} />
        <span className="h-full bg-[repeating-linear-gradient(135deg,var(--input)_0_3px,transparent_3px_6px)]" style={{ width: `${share.reservedPct}%` }} />
      </div>
      <p className="tabular text-xs text-muted-foreground">
        {formatUsd(budget.used_usd)} đã dùng + {formatUsd(budget.reserved_usd)} giữ chỗ / {formatUsd(budget.limit_usd)} · còn {formatUsd(share.remainingUsd)}
      </p>
    </li>
  );
}

function BudgetPanel({ budgets }: { budgets: BudgetStatus[] }) {
  return (
    <section aria-labelledby="budget-title" className="space-y-4 rounded-xl border bg-card p-5 xl:sticky xl:top-20">
      <div>
        <h2 id="budget-title" className="text-base font-semibold">Trần ngân sách</h2>
        <p className="text-xs text-muted-foreground">Phần gạch chéo là chi phí đang giữ chỗ cho truy vấn đang chạy. Sửa trần trong Cấu hình → Ngân sách.</p>
      </div>
      {budgets.length === 0 ? <p className="text-sm text-muted-foreground">Chưa đặt trần ngân sách.</p> : (
        <ul className="space-y-4">{budgets.map((b) => <BudgetBar key={`${b.scope}-${b.service}`} budget={b} />)}</ul>
      )}
    </section>
  );
}
