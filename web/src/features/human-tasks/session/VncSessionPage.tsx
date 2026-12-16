import { getRouteApi, Link } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import type { HumanTaskItem, VncClaim } from "@/api/types";
import { errorMessage } from "@/components/common/errors";
import { StatusBadge } from "@/components/common/StatusBadge";
import { labelOf, useMeta } from "@/meta/useMeta";

import { takeStashedClaim } from "../claim-stash";
import { formatRemaining, isPast, useNow } from "../countdown";
import { resolveHint, type ResolveHint } from "../resolve-hints";
import { ACTIVE_STATUSES, claimTask, useHumanTask, useReleaseTask, useResolveTask } from "../useHumanTasks";
import { SessionPanel } from "./SessionPanel";
import { useVncSession } from "./useVncSession";
import { VncViewport } from "./VncViewport";

const routeApi = getRouteApi("/_auth/human-tasks/$taskId/session");

/**
 * Shared remote-browser screen for login_1688 / captcha tasks (also opened by "Đăng nhập" on a
 * browser profile). The operator works inside the noVNC canvas; everything else stays outside it.
 */
export function VncSessionPage() {
  const { taskId: raw } = routeApi.useParams();
  const taskId = Number(raw);
  const { from } = routeApi.useSearch();
  const navigate = routeApi.useNavigate();
  const { data: meta } = useMeta();
  const now = useNow();
  const taskQuery = useHumanTask(taskId);
  const task = taskQuery.data;
  const [finished, setFinished] = useState(false);
  const [hint, setHint] = useState<ResolveHint | null>(null);
  const resolve = useResolveTask(taskId);
  const release = useReleaseTask(taskId);

  const claim = useCallback(async (): Promise<VncClaim> => takeStashedClaim(taskId) ?? claimTask(taskId), [taskId]);
  const expiresAt = task?.expires_at ?? null;
  const closedElsewhere = (task !== undefined && !ACTIVE_STATUSES.includes(task.status)) || taskQuery.isError;
  const expired = isPast(expiresAt, now);
  // Only claim once the task is known to be open/claimed: a closed task must not start a browser.
  const session = useVncSession({ claim, enabled: task !== undefined && !finished && !expired && !closedElsewhere });
  const taskDeadline = session.claim?.task_expires_at ?? expiresAt;

  const leave = useCallback(() => {
    if (from === "profiles") void navigate({ to: "/browser-profiles" });
    else void navigate({ to: "/human-tasks" });
  }, [from, navigate]);

  useEffect(() => {
    document.title = "Trình duyệt từ xa — AI Supplier Sourcing";
  }, []);

  // The API closes the VNC sockets when a task is resolved or released, so reconnects are put on
  // hold during the call and only resumed if the task stays open (keep_open / error).
  const onResolve = () => {
    setHint(null);
    session.hold();
    resolve.mutate(undefined, {
      onSuccess: () => {
        session.end();
        setFinished(true);
        toast.success("Đã xong việc. Hệ thống tiếp tục thu thập.");
        leave();
      },
      onError: (error) => {
        session.resume();
        const next = resolveHint(error);
        if (next) setHint(next);
        else toast.error(errorMessage(error));
      },
    });
  };
  const onRelease = () => {
    session.hold();
    release.mutate(undefined, {
      onSuccess: () => {
        session.end();
        setFinished(true);
        toast.info("Đã trả lại việc.");
        leave();
      },
      onError: (error) => {
        session.resume();
        toast.error(errorMessage(error));
      },
    });
  };

  const title = taskTitle(task, meta && labelOf(meta, "human_task_kind", task?.kind ?? "login_1688"), taskId);
  const canAct = !finished && !expired && !closedElsewhere && session.status !== "failed";

  return (
    <div className="flex min-w-0 flex-col gap-4 lg:h-[calc(100dvh-3.5rem-2*var(--space-page))]">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 space-y-1">
          <Link to={from === "profiles" ? "/browser-profiles" : "/human-tasks"} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeftIcon aria-hidden className="size-4" /> {from === "profiles" ? "Trình duyệt & tài khoản" : "Việc chờ người"}
          </Link>
          <h1 tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none [overflow-wrap:anywhere]">{title}</h1>
          <p className="text-sm text-muted-foreground">
            {task?.run_label ? <>Lần chạy: {task.run_label} · </> : null}Việc #{taskId}
          </p>
        </div>
        <Deadlines task={task} taskDeadline={taskDeadline} tokenDeadline={session.status === "connected" ? null : session.claim?.token_expires_at ?? null} now={now} />
      </header>
      {(expired || closedElsewhere) && !finished && (
        <p role="alert" className="rounded-lg border border-dashed p-3 text-sm">
          {expired ? "Việc đã hết hạn. Phiên trình duyệt từ xa đã đóng."
            : taskQuery.isError ? taskQuery.error.message : "Việc này đã được xử lý hoặc đóng ở nơi khác."}{" "}
          <Link to="/human-tasks" className="text-primary underline-offset-2 hover:underline">Về danh sách việc</Link>
        </p>
      )}
      <div className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <SessionPanel kind={task?.kind} profileLabel={task?.browser_profile_label ?? null} hint={hint} canAct={canAct}
          connected={session.status === "connected"} resolving={resolve.isPending} releasing={release.isPending}
          onResolve={onResolve} onRelease={onRelease} onFocusRemote={session.focus} />
        <div className="min-w-0 lg:col-start-1 lg:row-start-1 lg:grid">
          <VncViewport status={session.status} failures={session.failures} error={session.error} attach={session.attach}
            onRetry={session.retry} title={`Màn hình trình duyệt từ xa — ${task?.browser_profile_label ?? `việc #${taskId}`}`} />
        </div>
      </div>
    </div>
  );
}

function taskTitle(task: HumanTaskItem | undefined, kindLabel: string | undefined, taskId: number): string {
  if (!task) return `Việc #${taskId}`;
  const label = kindLabel ?? task.kind;
  return task.browser_profile_label ? `${label} · ${task.browser_profile_label}` : label;
}

function Deadlines({ task, taskDeadline, tokenDeadline, now }: {
  task: HumanTaskItem | undefined; taskDeadline: string | null; tokenDeadline: string | null; now: number;
}) {
  const urgent = !!taskDeadline && Date.parse(taskDeadline) - now < 5 * 60_000;
  return (
    <dl aria-live="polite" aria-atomic="true" className="grid gap-1 text-sm sm:text-right">
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        <dt className="text-muted-foreground">Việc hết hạn</dt>
        <dd><StatusBadge tone={urgent ? "danger" : task ? "warning" : "neutral"}>{formatRemaining(taskDeadline, now)}</StatusBadge></dd>
      </div>
      {tokenDeadline && (
        <div className="flex flex-wrap items-center gap-2 text-xs sm:justify-end">
          <dt className="text-muted-foreground">Mã kết nối</dt>
          <dd className="tabular">{formatRemaining(tokenDeadline, now)} (tự cấp lại khi nối lại)</dd>
        </div>
      )}
    </dl>
  );
}
