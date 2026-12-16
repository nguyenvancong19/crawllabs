import { useAuth } from "@/auth/auth-context";
import { useUsers } from "@/features/settings/useSettings";
import { runCostLabel } from "@/features/runs/progress";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRightIcon, PlusIcon } from "lucide-react";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { Meta, RunListItem } from "@/api/types";
import { RequireRole } from "@/auth/RequireRole";
import { LiveIndicator } from "@/components/common/LiveIndicator";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { useRunEvents } from "@/features/events/useRunEvents";
import { runKeys } from "@/features/runs/keys";
import { completionRatio, isActiveRun, querySegments } from "@/features/runs/progress";
import { formatDateTime, formatInt, formatPercent } from "@/lib/format";
import { RUN_STATUS_TONE, TONE_CLASS } from "@/lib/tones";
import { cn } from "@/lib/utils";
import { labelOf, useMeta } from "@/meta/useMeta";

const RECENT = 8;

function useRecentRuns() {
  return useQuery({
    queryKey: runKeys.list({ includeArchived: false, limit: 50 }),
    queryFn: async () => unwrap(await api.GET("/api/v1/runs", { params: { query: { include_archived: false, limit: 50 } } })),
  });
}

function Metrics({ items }: { items: [string, number][] }) {
  return <dl className="grid grid-cols-2 gap-4 rounded-xl border bg-card p-5 sm:grid-cols-4">
    {items.map(([label, value]) => <div key={label}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums">{formatInt(value)}</dd>
    </div>)}
  </dl>;
}

function AdminOverview() {
  const users = useUsers();
  if (users.isPending) return <LoadingRows rows={1} />;
  if (users.isError) return <ErrorState message={users.error.message} onRetry={() => void users.refetch()} />;
  if (users.data.some(user => !user.run_counts)) return <Metrics items={[["Tài khoản", users.data.length]]} />;
  const counts = users.data.map(user => user.run_counts ?? {});
  const total = counts.flatMap(Object.values).reduce((a, b) => a + b, 0);
  return <Metrics items={[
    ["Tài khoản", users.data.length], ["Nhiệm vụ có chủ sở hữu", total],
    ["Hoàn tất", counts.reduce((sum, row) => sum + (row.completed ?? 0), 0)],
    ["Thất bại", counts.reduce((sum, row) => sum + (row.failed ?? 0), 0)],
  ]} />;
}

export function DashboardPage() {
  const admin = useAuth().user?.role === "admin";
  const runs = useRecentRuns();
  const { data: meta } = useMeta();
  const active = runs.data?.items.filter((r) => isActiveRun(r.status)) ?? [];
  const live = useRunEvents({ enabled: active.length > 0 });

  return (
    <div className="space-y-8">
      <PageHeader title={admin ? "Tổng quan quản trị" : "Tổng quan cá nhân"} description="Thống kê cá nhân gồm tối đa 50 nhiệm vụ gần nhất chưa lưu trữ."
        actions={<RequireRole role="operator"><Button asChild><Link to="/runs/new"><PlusIcon aria-hidden /> Tạo lần chạy</Link></Button></RequireRole>} />
      {admin && <><AdminOverview /><h2 className="text-xl font-semibold">Nhiệm vụ của tôi</h2></>}
      {runs.isPending ? <LoadingRows rows={4} /> : runs.isError ? (
        <ErrorState message={runs.error.message} onRetry={() => void runs.refetch()} />
      ) : (
        <>
          <Metrics items={[
            ["Nhiệm vụ gần đây", runs.data.items.length], ["Đang chạy", active.length],
            ["Lượt nhà cung cấp", runs.data.items.reduce((sum, r) => sum + r.progress.suppliers, 0)],
            ["Thất bại", runs.data.items.filter(r => r.status === "failed").length],
          ]} />
          <section aria-labelledby="active-title" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="active-title" className="text-lg font-semibold">Đang chạy <span className="tabular text-muted-foreground">({active.length})</span></h2>
              {active.length > 0 && <LiveIndicator status={live} />}
            </div>
            {active.length === 0 ? (
              <EmptyState title="Không có lần chạy nào đang chạy" description="Tạo lần chạy mới hoặc xem kết quả các lần trước." />
            ) : (
              <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">{active.map((run) => <ActiveRunCard key={run.id} run={run} meta={meta} />)}</ul>
            )}
          </section>
          <RecentRuns runs={runs.data.items.slice(0, RECENT)} meta={meta} />
        </>
      )}
    </div>
  );
}

function ActiveRunCard({ run, meta }: { run: RunListItem; meta: Meta | undefined }) {
  const q = run.progress.queries;
  const segments = querySegments(q).filter((s) => s.key !== "pending" && s.percent > 0);
  return (
    <li className="relative space-y-3 rounded-xl border bg-card p-5 transition-shadow focus-within:ring-2 focus-within:ring-ring/50 hover:shadow-md">
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-semibold [overflow-wrap:anywhere]">
          <Link to="/runs/$runId" params={{ runId: String(run.id) }} className="after:absolute after:inset-0 focus-visible:outline-none">{run.label}</Link>
        </h3>
        <StatusBadge tone={RUN_STATUS_TONE[run.status] ?? "neutral"}>{labelOf(meta, "run_status", run.status)}</StatusBadge>
      </div>
      <div aria-hidden className="flex h-2 overflow-hidden rounded-full bg-muted">
        {segments.map((s) => <span key={s.key} className={cn("h-full", TONE_CLASS[s.tone], "bg-current")} style={{ width: `${s.percent}%` }} />)}
      </div>
      <dl className="grid grid-cols-4 gap-2 text-sm">
        {([["Xử lý", formatPercent(completionRatio(q))], ["NCC", formatInt(run.progress.suppliers)], ["Shortlist", formatInt(run.progress.shortlist)], ["Chi phí", runCostLabel(run.progress)]] as const).map(([label, value]) => (
          <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="tabular font-semibold">{value}</dd></div>
        ))}
      </dl>
    </li>
  );
}

function RecentRuns({ runs, meta }: { runs: RunListItem[]; meta: Meta | undefined }) {
  return (
    <section aria-labelledby="recent-title" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="recent-title" className="text-lg font-semibold">Gần đây</h2>
        <Link to="/runs" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">Tất cả lần chạy <ArrowRightIcon aria-hidden className="size-4" /></Link>
      </div>
      {runs.length === 0 ? <EmptyState title="Chưa có lần chạy nào" /> : (
        <ul className="divide-y rounded-xl border bg-card">
          {runs.map((run) => (
            <li key={run.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
              <Link to="/runs/$runId" params={{ runId: String(run.id) }} className="min-w-0 flex-1 font-medium hover:text-primary hover:underline">{run.label}</Link>
              <StatusBadge tone={RUN_STATUS_TONE[run.status] ?? "neutral"}>{labelOf(meta, "run_status", run.status)}</StatusBadge>
              <span className="tabular text-sm text-muted-foreground">{formatInt(run.progress.shortlist)} shortlist</span>
              <span className="tabular text-xs text-muted-foreground">{formatDateTime(run.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
