import type { BrowserProfileListItem, Meta } from "@/api/types";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Progress } from "@/components/ui/progress";
import { formatDateTime, formatInt } from "@/lib/format";
import { PROFILE_STATUS_TONE } from "@/lib/tones";
import { cn } from "@/lib/utils";

import { profileStatusLabel } from "./labels";

export function ProfileStatusBadge({ meta, status }: { meta: Meta | undefined; status: BrowserProfileListItem["status"] }) {
  return <StatusBadge tone={PROFILE_STATUS_TONE[status] ?? "neutral"}>{profileStatusLabel(meta, status)}</StatusBadge>;
}

/** session_ok is tri-state: true / false / never checked. */
export function SessionCell({ ok, checkedAt }: { ok: boolean | null; checkedAt: string | null }) {
  return (
    <div className="grid gap-0.5">
      {ok === null ? <StatusBadge tone="neutral">Chưa kiểm</StatusBadge>
        : ok ? <StatusBadge tone="success">Phiên còn tốt</StatusBadge>
          : <StatusBadge tone="danger">Mất phiên</StatusBadge>}
      {checkedAt && <span className="tabular text-xs text-muted-foreground">{formatDateTime(checkedAt)}</span>}
    </div>
  );
}

/** Daily page budget: bar + numbers (numbers carry the meaning, the bar is a glance aid). */
export function PagesBar({ today, limit, className }: { today: number; limit: number; className?: string }) {
  const pct = limit > 0 ? Math.min(100, Math.round((today / limit) * 100)) : 0;
  return (
    <div className={cn("grid min-w-28 gap-1", className)}>
      <Progress value={pct} aria-label={`Hôm nay đã dùng ${today} trên ${limit} trang`}
        className={cn(pct >= 90 && "[&>[data-slot=progress-indicator]]:bg-[var(--tone-warning-fg)]")} />
      <span className="tabular text-xs text-muted-foreground">{formatInt(today)} / {formatInt(limit)} trang</span>
    </div>
  );
}

/** Whether the profile's browser is open on its host (heartbeat). */
export function RunningDot({ running }: { running: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span aria-hidden className={cn("size-2 rounded-full", running ? "bg-[var(--tone-success-fg)]" : "bg-muted-foreground/40")} />
      {running ? "Trình duyệt đang mở" : "Trình duyệt đang tắt"}
    </span>
  );
}
