import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { createFileRoute } from "@tanstack/react-router";

import { SourcesSettingsPage } from "@/features/settings/SourcesSettingsPage";

export const Route = createFileRoute("/_auth/settings/sources")({
 component: () => <RequireRole role="admin" fallback={<ForbiddenState role="admin" />}><SourcesSettingsPage /></RequireRole> });
