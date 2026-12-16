import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { ConfigKind } from "@/api/types";

export const configKeys = {
  active: () => ["configs", "active"] as const,
  versions: (kind: ConfigKind) => ["configs", kind, "versions"] as const,
  version: (kind: ConfigKind, id: number) => ["configs", kind, "version", id] as const,
};

/** The editor sends raw YAML; the API parses it server-side. */
const YAML_BODY = { bodySerializer: (body: unknown) => body, headers: { "Content-Type": "application/yaml" } } as const;

export function useActiveConfigs() {
  return useQuery({
    queryKey: configKeys.active(),
    queryFn: async () => unwrap(await api.GET("/api/v1/configs")),
  });
}

export function useConfigVersions(kind: ConfigKind) {
  return useQuery({
    queryKey: configKeys.versions(kind),
    queryFn: async () => unwrap(await api.GET("/api/v1/configs/{kind}/versions", { params: { path: { kind } } })),
  });
}

export function useConfigVersion(kind: ConfigKind, id: number | undefined) {
  return useQuery({
    queryKey: configKeys.version(kind, id ?? 0),
    enabled: id !== undefined,
    staleTime: Number.POSITIVE_INFINITY, // versions are immutable
    queryFn: async () =>
      unwrap(await api.GET("/api/v1/configs/{kind}/versions/{version_id}", {
        params: { path: { kind, version_id: id ?? 0 }, query: { format: "yaml" } },
      })),
  });
}

export function useValidateConfig(kind: ConfigKind) {
  return useMutation({
    mutationFn: async (yamlText: string) =>
      unwrap(await api.POST("/api/v1/configs/{kind}/validate", { params: { path: { kind } }, body: yamlText, ...YAML_BODY })),
  });
}

export function useSaveConfig(kind: ConfigKind) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ yamlText, activate }: { yamlText: string; activate: boolean }) =>
      unwrap(await api.POST("/api/v1/configs/{kind}", { params: { path: { kind }, query: { activate } }, body: yamlText, ...YAML_BODY })),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: configKeys.versions(kind) });
      void client.invalidateQueries({ queryKey: configKeys.active() });
    },
  });
}

export function useActivateVersion(kind: ConfigKind) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (versionId: number) =>
      unwrap(await api.POST("/api/v1/configs/{kind}/versions/{version_id}/activate", { params: { path: { kind, version_id: versionId } } })),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: configKeys.versions(kind) });
      void client.invalidateQueries({ queryKey: configKeys.active() });
    },
  });
}
