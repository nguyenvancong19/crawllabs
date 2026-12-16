import { createFileRoute } from "@tanstack/react-router";

import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { vncSessionSearchSchema } from "@/features/human-tasks/session/search";
import { VncSessionPage } from "@/features/human-tasks/session/VncSessionPage";

export const Route = createFileRoute("/_auth/human-tasks/$taskId/session")({

  validateSearch: vncSessionSearchSchema,
  component: () => (
    <RequireRole role="operator" fallback={<ForbiddenState role="operator" />}>
      <VncSessionPage />
    </RequireRole>
  ),
});
