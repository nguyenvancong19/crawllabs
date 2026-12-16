import { z } from "zod";

export const PROFILE_TABS = ["profiles", "running", "hosts"] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];

/** URL state: active tab and the profile whose detail sheet is open (linkable). */
export const browserProfilesSearchSchema = z.object({
  tab: z.enum(PROFILE_TABS).optional().catch(undefined),
  profile: z.coerce.number().int().positive().optional().catch(undefined),
  status: z.enum(["draft", "needs_login", "ready", "busy", "cooling_down", "disabled", "error"]).optional().catch(undefined),
});
