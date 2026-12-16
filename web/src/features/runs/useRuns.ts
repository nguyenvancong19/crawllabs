import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";

import { runKeys } from "./keys";

export function useRuns(includeArchived = false) {
  return useQuery({
    queryKey: runKeys.list({ includeArchived }),
    queryFn: async () =>
      unwrap(await api.GET("/api/v1/runs", { params: { query: { include_archived: includeArchived, limit: 50 } } })),
    placeholderData: keepPreviousData,
  });
}
