import { RequireRole } from "@/auth/RequireRole";
import { ForbiddenState } from "@/components/common/QueryState";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { UsagePage } from "@/features/usage/UsagePage";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined);

export const Route = createFileRoute("/_auth/usage")({

  validateSearch: z.object({
    from: date,
    to: date,
    group_by: z.enum(["day", "month", "run", "service"]).optional().catch(undefined),
  }),
  component: () => <RequireRole role="admin" fallback={<ForbiddenState role="admin" />}><UsagePage /></RequireRole>,
});
