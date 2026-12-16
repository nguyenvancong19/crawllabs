import { ArchiveIcon, RotateCcwIcon, SquareIcon } from "lucide-react";

import type { RunDetail } from "@/api/types";
import { useHasRole } from "@/auth/RequireRole";
import { ConfirmButton } from "@/components/common/ConfirmButton";

import { isActiveRun } from "../progress";
import { RecomputeDialog } from "./RecomputeDialog";
import { useRunAction } from "./useRunDetail";

/** Role-gated run actions. Viewers see none; archive is admin-only. */
export function RunActions({ run }: { run: RunDetail }) {
  const isOperator = useHasRole("operator");
  const isAdmin = useHasRole("admin");
  const cancel = useRunAction(run.id, "cancel");
  const retry = useRunAction(run.id, "retry-blocked");
  const archive = useRunAction(run.id, "archive");
  if (!isOperator) return null;
  const active = isActiveRun(run.status);
  const blocked = run.progress.queries.blocked;

  return (
    <div className="flex flex-wrap gap-2">
      {active && (
        <ConfirmButton trigger={<><SquareIcon aria-hidden /> Hủy</>} title="Hủy lần chạy?" destructive confirmLabel="Hủy lần chạy"
          description="Các truy vấn chưa chạy sẽ dừng. Kết quả đã có vẫn được giữ lại." disabled={cancel.isPending} onConfirm={() => cancel.mutate()} />
      )}
      {!run.archived_at && <RecomputeDialog run={run} />}
      <ConfirmButton trigger={<><RotateCcwIcon aria-hidden /> Thử lại truy vấn bị chặn{blocked ? ` (${blocked})` : ""}</>}
        title="Thử lại truy vấn bị chặn?" confirmLabel="Thử lại" disabled={blocked === 0 || retry.isPending}
        description="Các truy vấn bị chặn (CAPTCHA, giới hạn tần suất…) sẽ được xếp lại. Mỗi lần thử có thể tính phí." onConfirm={() => retry.mutate()} />
      {isAdmin && !run.archived_at && !active && (
        <ConfirmButton trigger={<><ArchiveIcon aria-hidden /> Lưu trữ</>} title="Lưu trữ lần chạy?" confirmLabel="Lưu trữ"
          description="Lần chạy sẽ ẩn khỏi danh sách mặc định. Dữ liệu và bằng chứng vẫn được giữ." disabled={archive.isPending} onConfirm={() => archive.mutate()} />
      )}
    </div>
  );
}
