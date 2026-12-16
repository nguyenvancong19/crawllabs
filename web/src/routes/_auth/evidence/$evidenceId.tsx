import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

import { EvidencePage } from "@/features/evidence/EvidencePage";

export const Route = createFileRoute("/_auth/evidence/$evidenceId")({
  validateSearch: z.object({ tab: z.enum(["shot", "text", "html"]).optional().catch(undefined) }),
  component: EvidencePage,
});
