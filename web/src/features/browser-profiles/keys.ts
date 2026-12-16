import type { ProfileStatus } from "@/api/types";

export interface ProfileFilters {
  status?: ProfileStatus;
  host_id?: string;
}

/** Everything about profiles lives under ["browser-profiles"]; hosts under ["browser-hosts"]. */
export const profileKeys = {
  all: ["browser-profiles"] as const,
  lists: () => ["browser-profiles", "list"] as const,
  list: (filters: ProfileFilters) => ["browser-profiles", "list", filters] as const,
  detail: (id: number) => ["browser-profiles", "detail", id] as const,
  cookies: (id: number) => ["browser-profiles", "cookies", id] as const,
  concurrency: () => ["browser-profiles", "concurrency"] as const,
  hosts: () => ["browser-hosts"] as const,
};
