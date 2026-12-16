import { createFileRoute } from "@tanstack/react-router";

import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { UsersPage } from "@/features/settings/UsersPage";

export const Route = createFileRoute("/_auth/settings/users")({

  component: () => (
    <RequireRole role="admin" fallback={<ForbiddenState role="admin" />}>
      <UsersPage />
    </RequireRole>
  ),
});
