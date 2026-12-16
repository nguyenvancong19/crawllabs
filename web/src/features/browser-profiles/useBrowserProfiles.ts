import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { BrowserProfileCreate, BrowserProfileDetail, BrowserProfilePatch, ProfileAction } from "@/api/types";

import { profileKeys, type ProfileFilters } from "./keys";
import { normalizeLimits, type WireLimits } from "./schemas";

type WireDetail = Omit<BrowserProfileDetail, "limits"> & { limits: WireLimits };
const toDetail = (raw: WireDetail): BrowserProfileDetail => ({ ...raw, limits: normalizeLimits(raw.limits) });

const CONCURRENCY_POLL_MS = 15_000;
const HOSTS_POLL_MS = 30_000;

export function useBrowserProfiles(filters: ProfileFilters = {}, enabled = true) {
  return useQuery({
    queryKey: profileKeys.list(filters),
    queryFn: async () => unwrap(await api.GET("/api/v1/browser-profiles", { params: { query: { site: "alibaba1688", ...filters } } })),
    enabled,
  });
}

export function useBrowserProfile(id: number | undefined) {
  return useQuery({
    queryKey: profileKeys.detail(id ?? 0),
    queryFn: async () => toDetail(unwrap(await api.GET("/api/v1/browser-profiles/{profile_id}", { params: { path: { profile_id: id ?? 0 } } }))),
    enabled: id !== undefined,
  });
}

export function useCookieSummary(id: number, enabled: boolean) {
  return useQuery({
    queryKey: profileKeys.cookies(id),
    queryFn: async () => unwrap(await api.GET("/api/v1/browser-profiles/{profile_id}/cookies/summary", { params: { path: { profile_id: id } } })),
    enabled,
  });
}

export function useConcurrency(enabled = true) {
  return useQuery({
    queryKey: profileKeys.concurrency(),
    queryFn: async () => unwrap(await api.GET("/api/v1/browser-profiles/concurrency")),
    refetchInterval: CONCURRENCY_POLL_MS,
    enabled,
  });
}

export function useBrowserHosts(enabled: boolean) {
  return useQuery({
    queryKey: profileKeys.hosts(),
    queryFn: async () => unwrap(await api.GET("/api/v1/browser-hosts")),
    refetchInterval: HOSTS_POLL_MS,
    enabled,
  });
}

export function useCreateProfile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: BrowserProfileCreate) => toDetail(unwrap(await api.POST("/api/v1/browser-profiles", { body }))),
    onSuccess: () => void client.invalidateQueries({ queryKey: profileKeys.all }),
  });
}

export function usePatchProfile(id: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (patch: Omit<BrowserProfilePatch, "clear_proxy">) =>
      toDetail(unwrap(await api.PATCH("/api/v1/browser-profiles/{profile_id}", {
        params: { path: { profile_id: id } },
        body: { clear_proxy: false, ...patch },
      }))),
    onSuccess: (detail) => {
      client.setQueryData(profileKeys.detail(id), detail);
      void client.invalidateQueries({ queryKey: profileKeys.lists() });
    },
  });
}

/** start/stop/enable/disable/check-session → 202; results arrive as profile.* SSE events. */
export function useProfileAction(id: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (action: ProfileAction) =>
      unwrap(await api.POST("/api/v1/browser-profiles/{profile_id}/{action}", { params: { path: { profile_id: id, action } } })),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: profileKeys.all });
    },
  });
}

export function usePatchHostCapacity() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ hostId, capacity }: { hostId: string; capacity: number }) =>
      unwrap(await api.PATCH("/api/v1/browser-hosts/{host_id}", { params: { path: { host_id: hostId } }, body: { capacity } })),
    onSuccess: () => void client.invalidateQueries({ queryKey: profileKeys.hosts() }),
  });
}
