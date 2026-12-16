import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { CONFIG_KINDS } from "@/features/configs/config-kinds";
import { ConfigsPage } from "@/features/configs/ConfigsPage";

export const Route = createFileRoute("/_auth/configs")({
  validateSearch: z.object({
    kind: z.enum(CONFIG_KINDS).optional().catch(undefined),
    version: z.coerce.number().int().positive().optional().catch(undefined),
  }),
  component: () => <RequireRole role="admin" fallback={<ForbiddenState role="admin" />}><ConfigsPage /></RequireRole>,
});
