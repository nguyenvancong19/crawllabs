import { useQuery } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import { useAuth } from "@/auth/auth-context";
import { hasRole } from "@/auth/roles";
import { useBrowserProfiles } from "@/features/browser-profiles/useBrowserProfiles";
import { humanTaskKeys } from "@/features/human-tasks/useHumanTasks";

/** Same key as the inbox's "open" list, so SSE invalidation and the page share one cache entry. */
export const openHumanTasksKey = humanTaskKeys.list("open");

const BADGE_POLL_MS = 60_000;

export function useOpenHumanTaskCount(): number | undefined {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: openHumanTasksKey,
    queryFn: async () => unwrap(await api.GET("/api/v1/human-tasks", { params: { query: { status: "open" } } })),
    enabled: hasRole(user?.role, "operator"),
    refetchInterval: BADGE_POLL_MS,
  });
  return query.data?.length;
}

/** Profiles waiting for someone to log in (kept fresh by profile.status_changed events). */
export function useProfilesNeedingLoginCount(): number | undefined {
  const { user } = useAuth();
  return useBrowserProfiles({ status: "needs_login" }, hasRole(user?.role, "admin")).data?.length;
}
