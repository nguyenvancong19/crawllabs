import { useMutation, useQuery } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { KeywordPreviewRequest, RegionItem } from "@/api/types";

export const regionKeys = {
  all: ["regions"] as const,
  children: (parent: string | null) => [...regionKeys.all, parent ?? "provinces"] as const,
};

/** Sub-regions of `parent` (provinces for null); the catalog never changes while the app runs. */
export function useRegions(parent: string | null, enabled = true) {
  return useQuery({
    queryKey: regionKeys.children(parent),
    queryFn: async () => unwrap(await api.GET("/api/v1/meta/regions", { params: { query: parent ? { parent } : {} } })),
    staleTime: Number.POSITIVE_INFINITY,
    enabled,
  });
}

/** "Quảng Châu (广州市)" when a Vietnamese name exists, else the Chinese name. */
export function regionLabel(region: Pick<RegionItem, "name" | "name_vi">): string {
  return region.name_vi ? `${region.name_vi} (${region.name})` : region.name;
}

/** POST /runs/keyword-preview: the agreed keyword set before any search is paid for. */
export function useKeywordPreview() {
  return useMutation({
    mutationFn: async (body: KeywordPreviewRequest) => unwrap(await api.POST("/api/v1/runs/keyword-preview", { body })),
  });
}
