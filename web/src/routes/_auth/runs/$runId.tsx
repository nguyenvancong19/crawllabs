import { createFileRoute } from "@tanstack/react-router";

import { RunDetailPage } from "@/features/runs/detail/RunDetailPage";
import { runDetailSearchSchema } from "@/features/runs/detail/search";

export const Route = createFileRoute("/_auth/runs/$runId")({
  validateSearch: runDetailSearchSchema,
  component: RunDetailPage,
});
