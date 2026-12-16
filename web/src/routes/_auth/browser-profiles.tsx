import { createFileRoute } from "@tanstack/react-router";

import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { BrowserProfilesPage } from "@/features/browser-profiles/BrowserProfilesPage";
import { browserProfilesSearchSchema } from "@/features/browser-profiles/search";

export const Route = createFileRoute("/_auth/browser-profiles")({

  validateSearch: browserProfilesSearchSchema,
  component: () => (
    <RequireRole role="admin" fallback={<ForbiddenState role="admin" />}>
      <BrowserProfilesPage />
    </RequireRole>
  ),
});
