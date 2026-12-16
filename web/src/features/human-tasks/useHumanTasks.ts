import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/api/client";
import { unwrap } from "@/api/problem";
import type { HumanTaskItem, HumanTaskKind, HumanTaskStatus, RegistryClaim, VncClaim } from "@/api/types";

/** Keys live under ["human-tasks"] so every human_task.* SSE event refreshes them all. */
export const humanTaskKeys = {
  all: ["human-tasks"] as const,
  list: (status: HumanTaskStatus | undefined) => ["human-tasks", { status }] as const,
  detail: (taskId: number) => ["human-tasks", "detail", taskId] as const,
};

/** Kinds handled through the remote browser (noVNC). registry_lookup comes in a later phase. */
export const VNC_KINDS: ReadonlySet<HumanTaskKind> = new Set(["login_1688", "captcha"]);
export const ACTIVE_STATUSES: readonly HumanTaskStatus[] = ["open", "claimed"];

async function fetchTasks(status: HumanTaskStatus | undefined): Promise<HumanTaskItem[]> {
  return unwrap(await api.GET("/api/v1/human-tasks", { params: { query: { status } } }));
}

const expiryOf = (task: HumanTaskItem) => (task.expires_at ? Date.parse(task.expires_at) : Number.POSITIVE_INFINITY);

/** Soonest deadline first; tasks without a deadline go last, newest first among equals. */
export function sortByExpiry(tasks: readonly HumanTaskItem[]): HumanTaskItem[] {
  return [...tasks].sort((a, b) => expiryOf(a) - expiryOf(b) || Date.parse(b.created_at) - Date.parse(a.created_at));
}

export function useHumanTasks(status: HumanTaskStatus | undefined, enabled = true) {
  return useQuery({ queryKey: humanTaskKeys.list(status), queryFn: () => fetchTasks(status), enabled });
}

/** "Đang mở": open + claimed, merged from two cached lists (the open one also feeds the sidebar badge). */
export function useActiveHumanTasks() {
  return useQueries({
    queries: ACTIVE_STATUSES.map((status) => ({ queryKey: humanTaskKeys.list(status), queryFn: () => fetchTasks(status) })),
    combine: (results) => ({
      data: results.every((r) => r.data) ? results.flatMap((r) => r.data ?? []) : undefined,
      isPending: results.some((r) => r.isPending),
      error: results.find((r) => r.error)?.error ?? null,
      refetch: () => results.forEach((r) => void r.refetch()),
    }),
  });
}

/** One task (session page header, deadline and "still open?" check); human_task.* events refresh it. */
export function useHumanTask(taskId: number) {
  return useQuery({
    queryKey: humanTaskKeys.detail(taskId),
    queryFn: async () => unwrap(await api.GET("/api/v1/human-tasks/{task_id}", { params: { path: { task_id: taskId } } })),
    enabled: Number.isInteger(taskId) && taskId > 0,
  });
}

/** "Mine" is decided by user id; claimed_by is only a display name. */
export function isClaimedBy(task: HumanTaskItem, userId: number | undefined): boolean {
  return task.status === "claimed" && userId !== undefined && task.claimed_by_user_id === userId;
}

export function isVncClaim(claim: VncClaim | RegistryClaim): claim is VncClaim {
  return claim.kind === "vnc";
}

export async function claimTask(taskId: number): Promise<VncClaim> {
  const claim = unwrap(await api.POST("/api/v1/human-tasks/{task_id}/claim", { params: { path: { task_id: taskId } } }));
  if (!isVncClaim(claim)) throw new Error("Việc này không dùng trình duyệt từ xa.");
  return claim;
}

export function useClaimTask() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: claimTask,
    onSettled: () => void client.invalidateQueries({ queryKey: humanTaskKeys.all }),
  });
}

export function useReleaseTask(taskId: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () => unwrap(await api.POST("/api/v1/human-tasks/{task_id}/release", { params: { path: { task_id: taskId } } })),
    onSettled: () => void client.invalidateQueries({ queryKey: humanTaskKeys.all }),
  });
}

export function useResolveTask(taskId: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      unwrap(await api.POST("/api/v1/human-tasks/{task_id}/resolve", { params: { path: { task_id: taskId } }, body: {} })),
    onSuccess: () => void client.invalidateQueries({ queryKey: humanTaskKeys.all }),
  });
}
