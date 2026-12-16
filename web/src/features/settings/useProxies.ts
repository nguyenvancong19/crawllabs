import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { components } from "@/api/schema";

export type Proxy = components["schemas"]["ProxyOut"];
export type WebsiteProxy = components["schemas"]["WebsiteProxyOut"];

export const proxyKeys = {
  list: ["proxies"] as const,
  website: ["proxies", "website"] as const,
};

export function useProxies() {
  return useQuery({ queryKey: proxyKeys.list, queryFn: async () => unwrap(await api.GET("/api/v1/proxies")) });
}

export function useWebsiteProxy() {
  return useQuery({ queryKey: proxyKeys.website, queryFn: async () => unwrap(await api.GET("/api/v1/proxies/website")) });
}

/** Every proxy mutation changes the list (status, approval) and possibly the website choice. */
function useProxyMutation<T, R>(fn: (input: T) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => void client.invalidateQueries({ queryKey: proxyKeys.list }) });
}

export function useAddProxies() {
  return useProxyMutation(async (body: { text: string; label_prefix: string }) => unwrap(await api.POST("/api/v1/proxies/bulk", { body })));
}

export function useProbeProxy() {
  return useProxyMutation(async (id: number) => unwrap(await api.POST("/api/v1/proxies/{proxy_id}/probe", { params: { path: { proxy_id: id } } })));
}

export function useApproveProxy() {
  return useProxyMutation(async ({ id, approvalRef }: { id: number; approvalRef: string }) =>
    unwrap(await api.POST("/api/v1/proxies/{proxy_id}/approve", { params: { path: { proxy_id: id } }, body: { approval_ref: approvalRef } })));
}

export function useRevokeProxy() {
  return useProxyMutation(async (id: number) => unwrap(await api.POST("/api/v1/proxies/{proxy_id}/revoke", { params: { path: { proxy_id: id } } })));
}

export function useDeleteProxy() {
  return useProxyMutation(async (id: number) => {
    const result = await api.DELETE("/api/v1/proxies/{proxy_id}", { params: { path: { proxy_id: id } } });
    unwrap({ ...result, data: undefined });
  });
}

export function useSetWebsiteProxy() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: { proxy_id: number | null; use: "fallback" | "always" }) => unwrap(await api.PUT("/api/v1/proxies/website", { body })),
    onSuccess: (data) => client.setQueryData(proxyKeys.website, data),
  });
}
