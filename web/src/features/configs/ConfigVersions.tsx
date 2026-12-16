import { CheckIcon } from "lucide-react";
import { toast } from "sonner";

import type { ConfigKind } from "@/api/types";
import { ConfirmButton } from "@/components/common/ConfirmButton";
import { errorMessage } from "@/components/common/errors";
import { ErrorState, LoadingRows } from "@/components/common/QueryState";
import { StatusBadge } from "@/components/common/StatusBadge";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import { useActivateVersion, useConfigVersions } from "./useConfigs";

interface ConfigVersionsProps {
  kind: ConfigKind;
  selectedId: number | undefined;
  canEdit: boolean;
  onView: (versionId: number) => void;
}

export function ConfigVersions({ kind, selectedId, canEdit, onView }: ConfigVersionsProps) {
  const versions = useConfigVersions(kind);
  const activate = useActivateVersion(kind);
  if (versions.isPending) return <LoadingRows rows={3} />;
  if (versions.isError) return <ErrorState message={versions.error.message} onRetry={() => void versions.refetch()} />;

  const onActivate = (id: number) =>
    activate.mutate(id, {
      onSuccess: () => toast.success(`Đã kích hoạt v${id}`, { description: "Áp dụng cho lần chạy tạo từ bây giờ." }),
      onError: (error) => toast.error(errorMessage(error)),
    });

  return (
    <ol className="space-y-2" aria-label="Lịch sử version">
      {versions.data.map((v) => (
        <li key={v.id} className={cn("space-y-1.5 rounded-lg border bg-card p-3", v.id === selectedId && "border-primary ring-1 ring-primary/30")}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="tabular font-semibold">v{v.id}</span>
            {v.is_active && <StatusBadge tone="success">Đang kích hoạt</StatusBadge>}
            <span className="tabular ml-auto text-xs text-muted-foreground">{formatDateTime(v.created_at)}</span>
          </div>
          {v.note && <p className="text-sm">{v.note}</p>}
          <p className="text-xs text-muted-foreground">{v.created_by ?? "hệ thống"} · sha {v.sha256.slice(0, 8)}</p>
          <div className="flex gap-2">
            <Button size="xs" variant={v.id === selectedId ? "secondary" : "ghost"} onClick={() => onView(v.id)} aria-pressed={v.id === selectedId}>
              {v.id === selectedId ? <><CheckIcon aria-hidden /> Đang xem</> : "Xem"}
            </Button>
            {canEdit && !v.is_active && (
              <ConfirmButton trigger="Kích hoạt" variant="ghost" title={`Kích hoạt v${v.id}?`} confirmLabel="Kích hoạt" disabled={activate.isPending}
                description="Version này sẽ áp dụng cho các lần chạy tạo sau. Lần chạy đã có giữ nguyên cấu hình cũ cho tới khi bạn bấm “Tính lại”."
                onConfirm={() => onActivate(v.id)} />
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
