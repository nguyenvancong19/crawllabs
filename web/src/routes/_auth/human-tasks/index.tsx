import { createFileRoute } from "@tanstack/react-router";

import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { HumanTasksPage } from "@/features/human-tasks/HumanTasksPage";
import { humanTasksSearchSchema } from "@/features/human-tasks/search";

export const Route = createFileRoute("/_auth/human-tasks/")({

  validateSearch: humanTasksSearchSchema,
  component: () => (
    <RequireRole role="operator" fallback={<ForbiddenState role="operator" />}>
      <HumanTasksPage />
    </RequireRole>
  ),
});
