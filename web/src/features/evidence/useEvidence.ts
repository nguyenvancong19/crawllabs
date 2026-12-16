import { useQuery } from "@tanstack/react-query";

import { api } from "@/api/client";
import { ApiError, unwrap } from "@/api/problem";

import { resolveContentUrl, type ContentKind } from "./content-url";

/** Presigned links are short-lived; refetch a little before they expire. */
const URL_STALE_MS = 60_000;

export function useEvidenceMeta(evidenceId: number) {
  return useQuery({
    queryKey: ["evidence", evidenceId],
    queryFn: async () => unwrap(await api.GET("/api/v1/evidence/{evidence_id}", { params: { path: { evidence_id: evidenceId } } })),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useEvidenceUrl(evidenceId: number, kind: ContentKind, enabled = true) {
  return useQuery({
    queryKey: ["evidence", evidenceId, "url", kind],
    enabled,
    staleTime: URL_STALE_MS,
    queryFn: async () => {
      const result = unwrap(await api.GET("/api/v1/evidence/{evidence_id}/content", {
        params: {
          path: { evidence_id: evidenceId },
          query: { kind, format: "json", ...(kind === "html" ? { view: "sandbox" as const } : {}) },
        },
      }));
      const url = resolveContentUrl(result.url, kind);
      if (!url) throw new ApiError(422, "Đường dẫn nội dung không hợp lệ.");
      return { url, expiresAt: result.expires_at };
    },
  });
}

/** Extracted page text. The URL already carries its authorisation, so no bearer header is sent. */
export function useEvidenceText(evidenceId: number, enabled: boolean) {
  const link = useEvidenceUrl(evidenceId, "text", enabled);
  const text = useQuery({
    queryKey: ["evidence", evidenceId, "text"],
    enabled: enabled && link.isSuccess,
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => {
      const url = link.data?.url;
      if (!url) throw new ApiError(404, "Chưa có văn bản.");
      const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
      if (!response.ok) throw new ApiError(response.status, "Không tải được văn bản đã trích xuất.");
      return response.text();
    },
  });
  return { link, text };
}
