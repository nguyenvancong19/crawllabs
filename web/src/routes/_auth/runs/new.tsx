import { createFileRoute } from "@tanstack/react-router";

import { RequireRole } from "@/auth/RequireRole";
import { EmptyState } from "@/components/common/QueryState";
import { CreateRunPage } from "@/features/runs/create/CreateRunPage";

export const Route = createFileRoute("/_auth/runs/new")({

  component: () => (
    <RequireRole role="operator" fallback={<EmptyState title="Bạn không có quyền tạo lần chạy" description="Cần vai trò Vận hành hoặc Quản trị." />}>
      <CreateRunPage />
    </RequireRole>
  ),
});
