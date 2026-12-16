import { CheckCircle2Icon, XCircleIcon } from "lucide-react";

import type { ValidateResult } from "@/api/types";
import { StatusBadge } from "@/components/common/StatusBadge";

import { toDiffRows } from "./diff-format";

/** Validation outcome: errors (path + message) and the JSON-Patch diff against the active version. */
export function ValidationPanel({ result }: { result: ValidateResult }) {
  const rows = toDiffRows(result.diff);
  const errors = result.errors ?? [];
  return (
    <section aria-label="Kết quả kiểm tra" aria-live="polite" className="space-y-3 rounded-xl border bg-card p-4">
      {result.valid ? (
        <p className="flex items-center gap-2 text-sm font-medium text-[var(--tone-success-fg)]">
          <CheckCircle2Icon aria-hidden className="size-4" /> Hợp lệ — có thể lưu thành version mới.
        </p>
      ) : (
        <div role="alert" className="space-y-2">
          <p className="flex items-center gap-2 text-sm font-medium text-destructive">
            <XCircleIcon aria-hidden className="size-4" /> {errors.length} lỗi cần sửa
          </p>
          <ul className="space-y-1 text-sm">
            {errors.map((error, i) => (
              <li key={`${error.path}-${i}`} className="rounded-md bg-[var(--tone-danger-bg)] px-3 py-1.5 text-[var(--tone-danger-fg)]">
                <code className="font-mono text-xs font-semibold">{error.path || "(gốc)"}</code> — {error.message}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="space-y-1.5">
        <h3 className="text-sm font-semibold">Thay đổi so với version đang kích hoạt</h3>
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">Không có thay đổi.</p> : (
          <ul className="divide-y rounded-lg border text-sm">
            {rows.map((row, i) => (
              <li key={`${row.path}-${i}`} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2">
                <StatusBadge tone={row.tone} className="w-16 justify-center">{row.label}</StatusBadge>
                <code className="font-mono text-xs font-semibold [overflow-wrap:anywhere]">{row.path}</code>
                {row.value !== null && <code className="min-w-0 flex-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{row.value}</code>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
