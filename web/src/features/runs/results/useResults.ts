import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { QueryStatus, RunDetail, SupplierType, VerificationStatus } from "@/api/types";

import { runKeys, supplierHistoryKey, type QueryLogFilters, type SupplierFilters } from "../keys";

const SUPPLIER_PAGE = 50;
const QUERY_PAGE = 50;

type Sort = "-score" | "score" | "rank" | "name" | "group";

export function useSuppliers(runId: number, filters: SupplierFilters) {
  return useInfiniteQuery({
    queryKey: runKeys.suppliers(runId, filters),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      unwrap(await api.GET("/api/v1/runs/{run_id}/suppliers", {
        params: {
          path: { run_id: runId },
          query: {
            list: filters.list,
            q: filters.q || undefined,
            type: filters.type as SupplierType | undefined,
            flag_level: filters.flag_level as "critical" | "warning" | "check" | "note" | undefined,
            verification: filters.verification as VerificationStatus | undefined,
            is_new: filters.is_new,
            group: filters.group as "A" | "B" | "C" | "D" | undefined,
            follow_up: filters.follow_up as "need_contact" | "need_check" | "ready" | undefined,
            sort: filters.sort as Sort | undefined,
            snapshot: filters.snapshot,
            cursor: pageParam,
            limit: SUPPLIER_PAGE,
          },
        },
      })),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  });
}

export function useQueryLog(runId: number, filters: QueryLogFilters) {
  const client = useQueryClient();
  return useInfiniteQuery({
    queryKey: runKeys.queries(runId, filters),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) =>
      unwrap(await api.GET("/api/v1/runs/{run_id}/queries", {
        params: {
          path: { run_id: runId },
          query: {
            source: filters.source,
            status: filters.status as QueryStatus | undefined,
            expand: "attempts",
            cursor: pageParam,
            limit: QUERY_PAGE,
          },
        },
      })),
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
    refetchInterval: () => {
      const run = client.getQueryData<RunDetail>(runKeys.detail(runId));
      return run && ["queued", "running", "partial"].includes(run.status) ? 5_000 : false;
    },
  });
}

export function useSupplierDetail(runId: number, supplierId: number | undefined) {
  return useQuery({
    queryKey: runKeys.supplier(runId, supplierId ?? 0),
    enabled: supplierId !== undefined,
    queryFn: async () =>
      unwrap(await api.GET("/api/v1/runs/{run_id}/suppliers/{supplier_id}", {
        params: { path: { run_id: runId, supplier_id: supplierId ?? 0 } },
      })),
  });
}

export function useSupplierHistory(supplierId: number | undefined) {
  return useQuery({
    queryKey: supplierHistoryKey(supplierId ?? 0),
    enabled: supplierId !== undefined,
    queryFn: async () =>
      unwrap(await api.GET("/api/v1/suppliers/{supplier_id}/history", { params: { path: { supplier_id: supplierId ?? 0 } } })),
  });
}
