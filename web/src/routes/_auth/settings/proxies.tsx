import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { createFileRoute } from "@tanstack/react-router";

import { ProxiesPage } from "@/features/settings/ProxiesPage";

export const Route = createFileRoute("/_auth/settings/proxies")({
 component: () => <RequireRole role="admin" fallback={<ForbiddenState role="admin" />}><ProxiesPage /></RequireRole> });
