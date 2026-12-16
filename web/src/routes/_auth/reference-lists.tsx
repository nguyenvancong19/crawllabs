import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { createFileRoute } from "@tanstack/react-router";

import { ReferenceListsPage } from "@/features/reference-lists/ReferenceListsPage";

export const Route = createFileRoute("/_auth/reference-lists")({ component: () => <RequireRole role="operator" fallback={<ForbiddenState role="operator" />}><ReferenceListsPage /></RequireRole> });
