import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { createFileRoute } from "@tanstack/react-router";

import { ComingSoon } from "@/app/ComingSoon";

export const Route = createFileRoute("/_auth/schedules")({

  component: () => (
    <RequireRole role="admin" fallback={<ForbiddenState role="admin" />}><ComingSoon title="Lịch chạy" phase="sau"
      description="Lên lịch chạy định kỳ (cron) chưa có trong phiên bản này. Hiện tại hãy tạo lần chạy thủ công." /></RequireRole>
  ),
});
