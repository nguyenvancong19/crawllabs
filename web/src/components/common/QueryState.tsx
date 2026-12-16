import { AlertTriangleIcon, InboxIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";

export function LoadingRows({ rows = 5 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Đang tải" className="space-y-2">
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-14 w-full" />)}
    </div>
  );
}

export function EmptyState({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <Empty role="status" className="border border-dashed">
      <EmptyHeader>
        <EmptyMedia variant="icon"><InboxIcon aria-hidden /></EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action}
    </Empty>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Empty role="alert" className="border border-dashed border-destructive/40">
      <EmptyHeader>
        <EmptyMedia variant="icon"><AlertTriangleIcon aria-hidden className="text-destructive" /></EmptyMedia>
        <EmptyTitle>Không tải được dữ liệu</EmptyTitle>
        <EmptyDescription>{message}</EmptyDescription>
      </EmptyHeader>
      {onRetry && <Button variant="outline" onClick={onRetry}>Thử lại</Button>}
    </Empty>
  );
}

const ROLE_NAME = { admin: "Quản trị", operator: "Người dùng", viewer: "Chỉ xem" } as const;

export function ForbiddenState({ role }: { role: keyof typeof ROLE_NAME }) {
  return <EmptyState title="Bạn không có quyền xem trang này" description={`Cần vai trò ${ROLE_NAME[role]}.`} />;
}
