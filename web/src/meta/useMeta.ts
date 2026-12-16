import { useQuery } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { Meta } from "@/api/types";

export const metaQueryKey = ["meta"] as const;

export function useMeta() {
  return useQuery({
    queryKey: metaQueryKey,
    queryFn: async () => unwrap(await api.GET("/api/v1/meta", { params: { query: { lang: "vi" } } })),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Vietnamese label for an enum value; falls back to the raw key so nothing renders empty. */
export function labelOf(meta: Meta | undefined, group: string, key: string): string {
  return meta?.labels[group]?.[key] ?? key;
}
