import type { LiveStatus } from "@/features/events/useRunEvents";
import { cn } from "@/lib/utils";

const COPY: Record<LiveStatus, { label: string; dot: string }> = {
  live: { label: "Đang cập nhật trực tiếp", dot: "bg-[var(--tone-success-fg)] animate-pulse" },
  connecting: { label: "Đang kết nối luồng trực tiếp…", dot: "bg-[var(--tone-info-fg)]" },
  reconnecting: { label: "Mất kết nối, đang thử lại…", dot: "bg-[var(--tone-warning-fg)]" },
  unsupported: { label: "Trình duyệt không hỗ trợ cập nhật trực tiếp", dot: "bg-muted-foreground" },
  disabled: { label: "Đã dừng cập nhật trực tiếp", dot: "bg-muted-foreground" },
};

/** Polite live region so screen readers hear connection changes, not every progress tick. */
export function LiveIndicator({ status, className }: { status: LiveStatus; className?: string }) {
  const { label, dot } = COPY[status];
  return (
    <p role="status" aria-live="polite" className={cn("inline-flex items-center gap-2 text-xs text-muted-foreground", className)}>
      <span aria-hidden className={cn("size-2 rounded-full", dot)} />
      {label}
    </p>
  );
}
