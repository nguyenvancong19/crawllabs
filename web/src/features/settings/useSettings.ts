import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { CredentialSource, UserCreate, UserPatch } from "@/api/types";

const HEALTH_POLL_MS = 30_000;

export const settingsKeys = {
  llm: ["llm", "providers"] as const,
  credentials: ["sources", "credentials"] as const,
  health: ["sources", "health"] as const,
  users: ["users"] as const,
};

/** Responses with 204 have no body; unwrap still checks the status. */
const noContent = (result: { error?: unknown; response: Response }) => {
  unwrap({ ...result, data: undefined });
};

export function useLlmProviders() {
  return useQuery({ queryKey: settingsKeys.llm, queryFn: async () => unwrap(await api.GET("/api/v1/llm/providers")) });
}

export function useSetLlmSecret() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ name, apiKey }: { name: string; apiKey: string }) =>
      noContent(await api.PUT("/api/v1/llm/providers/{name}/secret", { params: { path: { name } }, body: { api_key: apiKey } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: settingsKeys.llm }),
  });
}

export function useTestLlm() {
  return useMutation({
    mutationFn: async (body: { provider: string; model: string }) => unwrap(await api.POST("/api/v1/llm/test", { body })),
  });
}

const CREDENTIAL_SOURCES: readonly string[] = ["dataforseo"] satisfies readonly CredentialSource[];

export function isCredentialSource(value: string): value is CredentialSource {
  return CREDENTIAL_SOURCES.includes(value);
}

export function useSourceCredentials() {
  return useQuery({ queryKey: settingsKeys.credentials, queryFn: async () => unwrap(await api.GET("/api/v1/sources/credentials")) });
}

export function useSetSourceCredentials() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ source, login, password }: { source: CredentialSource; login: string; password: string }) =>
      noContent(await api.PUT("/api/v1/sources/{source}/credentials", { params: { path: { source } }, body: { login, password } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: settingsKeys.credentials }),
  });
}

export function useSourceHealth() {
  return useQuery({
    queryKey: settingsKeys.health,
    queryFn: async () => unwrap(await api.GET("/api/v1/sources/health")),
    refetchInterval: HEALTH_POLL_MS,
  });
}

export function useUsers() {
  return useQuery({ queryKey: settingsKeys.users, queryFn: async () => unwrap(await api.GET("/api/v1/users")) });
}

export function useCreateUser() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: UserCreate) => unwrap(await api.POST("/api/v1/users", { body })),
    onSuccess: () => void client.invalidateQueries({ queryKey: settingsKeys.users }),
  });
}

export function usePatchUser() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, patch }: { id: number; patch: UserPatch }) =>
      unwrap(await api.PATCH("/api/v1/users/{user_id}", { params: { path: { user_id: id } }, body: patch })),
    onSuccess: () => void client.invalidateQueries({ queryKey: settingsKeys.users }),
  });
}
