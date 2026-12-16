import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { MonitorPlayIcon } from "lucide-react";
import { toast } from "sonner";

import { ApiError } from "@/api/problem";
import type { HumanTaskItem, HumanTaskStatus, Meta } from "@/api/types";
import { useAuth } from "@/auth/auth-context";
import { errorMessage } from "@/components/common/errors";
import { FilterSelect } from "@/components/common/FilterSelect";
import { LiveIndicator } from "@/components/common/LiveIndicator";
import { PageHeader } from "@/components/common/PageHeader";
import { EmptyState, ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useRunEvents } from "@/features/events/useRunEvents";
import { formatDateTime } from "@/lib/format";
import { HUMAN_TASK_STATUS_TONE } from "@/lib/tones";
import { labelOf, useMeta } from "@/meta/useMeta";

import { stashClaim } from "./claim-stash";
import { formatRemaining, useNow } from "./countdown";
import type { TaskFilter } from "./search";
import { isClaimedBy, sortByExpiry, useActiveHumanTasks, useClaimTask, useHumanTasks, VNC_KINDS } from "./useHumanTasks";

const routeApi = getRouteApi("/_auth/human-tasks/");

const STATUS_FALLBACK: Record<HumanTaskStatus, string> = {
  open: "Đang chờ", claimed: "Đã nhận", done: "Xong", expired: "Hết hạn", cancelled: "Đã hủy",
};
const FILTER_OPTIONS: Array<{ value: TaskFilter; label: string }> = [
  { value: "active", label: "Đang mở (chờ + đã nhận)" },
  ...(Object.entries(STATUS_FALLBACK) as Array<[HumanTaskStatus, string]>).map(([value, label]) => ({ value, label })),
];

const statusLabel = (meta: Meta | undefined, status: HumanTaskStatus) =>
  meta?.labels.human_task_status?.[status] ?? STATUS_FALLBACK[status];

/** Active filter → open + claimed (two cached lists); otherwise one list by status. */
function useTaskList(filter: TaskFilter) {
  const merged = useActiveHumanTasks();
  const single = useHumanTasks(filter === "all" || filter === "active" ? undefined : filter, filter !== "active");
  if (filter === "active") return merged;
  return { data: single.data, isPending: single.isPending, error: single.error, refetch: () => void single.refetch() };
}

export function HumanTasksPage() {
  const { status } = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const filter: TaskFilter = status ?? "active";
  const tasks = useTaskList(filter);
  const { data: meta } = useMeta();
  const live = useRunEvents(); // human_task.* events refresh these lists

  return (
    <div className="space-y-6">
      <PageHeader title="Việc chờ người"
        description="Những bước máy không tự làm được: đăng nhập 1688 và giải xác minh (qua trình duyệt từ xa), tra cứu đăng ký kinh doanh." />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <FilterSelect label="Trạng thái" value={filter === "all" ? undefined : filter} options={FILTER_OPTIONS}
          onChange={(v) => void navigate({ search: { status: (v as TaskFilter | undefined) ?? "all" }, replace: true })} />
        <LiveIndicator status={live} />
      </div>
      {tasks.isPending ? <LoadingRows rows={3} /> : tasks.error || !tasks.data ? (
        <ErrorState message={tasks.error?.message ?? "Không tải được danh sách."} onRetry={tasks.refetch} />
      ) : tasks.data.length === 0 ? (
        <EmptyState title="Không có việc nào"
          description="Khi trình duyệt 1688 cần đăng nhập hoặc gặp xác minh, việc sẽ hiện ở đây và có thông báo." />
      ) : <TasksTable tasks={sortByExpiry(tasks.data)} meta={meta} />}
    </div>
  );
}

function TasksTable({ tasks, meta }: { tasks: HumanTaskItem[]; meta: Meta | undefined }) {
  const now = useNow();
  return (
    <div className="overflow-x-auto rounded-xl border bg-card">
      <Table>
        <caption className="sr-only">Danh sách việc chờ người, việc sắp hết hạn ở trên</caption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Loại việc</TableHead><TableHead scope="col">Trạng thái</TableHead>
            <TableHead scope="col">Hết hạn</TableHead><TableHead scope="col">Đối tượng</TableHead>
            <TableHead scope="col">Lần chạy</TableHead><TableHead scope="col">Người nhận</TableHead>
            <TableHead scope="col"><span className="sr-only">Thao tác</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tasks.map((t) => (
            <TableRow key={t.id}>
              <TableCell>
                <span className="font-medium">{labelOf(meta, "human_task_kind", t.kind)}</span>
                {t.reason && <span className="block text-xs text-muted-foreground">{labelOf(meta, "reason_code", t.reason)}</span>}
              </TableCell>
              <TableCell><StatusBadge tone={HUMAN_TASK_STATUS_TONE[t.status] ?? "neutral"}>{statusLabel(meta, t.status)}</StatusBadge></TableCell>
              <TableCell className="whitespace-nowrap">
                <span className="tabular">{t.status === "open" || t.status === "claimed" ? formatRemaining(t.expires_at, now) : "—"}</span>
                <span className="tabular block text-xs text-muted-foreground">{formatDateTime(t.expires_at)}</span>
              </TableCell>
              <TableCell className="max-w-56 whitespace-normal">{t.browser_profile_label ?? t.supplier_name ?? "—"}</TableCell>
              <TableCell className="max-w-64 whitespace-normal">
                {t.run_id ? <Link to="/runs/$runId" params={{ runId: String(t.run_id) }} className="text-primary hover:underline">{t.run_label ?? `#${t.run_id}`}</Link> : "—"}
              </TableCell>
              <TableCell className="whitespace-normal">
                {t.claimed_by ?? "—"}
                {t.claimed_at && <span className="tabular block text-xs text-muted-foreground">{formatDateTime(t.claimed_at)}</span>}
              </TableCell>
              <TableCell className="text-right"><TaskAction task={t} /></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function TaskAction({ task }: { task: HumanTaskItem }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const claim = useClaimTask();
  const open = () => void navigate({ to: "/human-tasks/$taskId/session", params: { taskId: String(task.id) }, search: { from: "tasks" } });

  if (!VNC_KINDS.has(task.kind)) {
    return task.status === "open" || task.status === "claimed" ? <StatusBadge tone="neutral">Xử lý: sắp có</StatusBadge> : null;
  }
  if (isClaimedBy(task, user?.id)) {
    return <Button size="sm" variant="outline" onClick={open}><MonitorPlayIcon aria-hidden /> Tiếp tục</Button>;
  }
  if (task.status === "claimed") {
    return <span className="text-xs text-muted-foreground">Người khác đang xử lý</span>;
  }
  if (task.status !== "open") return null;
  const onClaim = () => claim.mutate(task.id, {
    onSuccess: (result) => {
      stashClaim(task.id, result);
      open();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === "ALREADY_CLAIMED") {
        const who = typeof error.extra.claimed_by_name === "string" ? error.extra.claimed_by_name : "người khác";
        toast.warning(`Việc đã được ${who} nhận trước.`);
      } else {
        toast.error(errorMessage(error));
      }
    },
  });
  return (
    <Button size="sm" onClick={onClaim} disabled={claim.isPending}>
      {claim.isPending ? <Spinner aria-label="Đang nhận" /> : <MonitorPlayIcon aria-hidden />} Nhận việc
    </Button>
  );
}
