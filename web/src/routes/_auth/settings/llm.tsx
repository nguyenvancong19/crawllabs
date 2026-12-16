import { createFileRoute } from "@tanstack/react-router";

import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { LlmSettingsPage } from "@/features/settings/LlmSettingsPage";

export const Route = createFileRoute("/_auth/settings/llm")({

  component: () => (
    <RequireRole role="admin" fallback={<ForbiddenState role="admin" />}>
      <LlmSettingsPage />
    </RequireRole>
  ),
});
