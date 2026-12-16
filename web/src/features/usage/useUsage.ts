import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";

export type GroupBy = "day" | "month" | "run" | "service";

export function useUsage(range: { from: string; to: string } | null, groupBy: GroupBy) {
  return useQuery({
    queryKey: ["usage", range, groupBy],
    enabled: range !== null,
    placeholderData: keepPreviousData,
    queryFn: async () =>
      unwrap(await api.GET("/api/v1/usage", { params: { query: { from: range?.from, to: range?.to, group_by: groupBy } } })),
  });
}
