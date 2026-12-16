import type { QueryClient } from "@tanstack/react-query";

import type { BrowserHostOut, BrowserProfileDetail, BrowserProfileListItem, SseEventData } from "@/api/types";
import { profileKeys } from "@/features/browser-profiles/keys";

import type { EventNotice } from "./apply-event";

type ProfileEvent = Extract<SseEventData, { type: "profile.status_changed" | "profile.session_checked" | "profile.lease_changed" }>;
type HostEvent = Extract<SseEventData, { type: "host.status_changed" }>;
type HumanTaskEvent = Extract<SseEventData, { type: `human_task.${string}` }>;

const VNC_TASK_TITLE: Record<string, string> = { login_1688: "Cần đăng nhập 1688", captcha: "Cần giải xác minh (CAPTCHA) trên 1688" };

function patchProfile<T extends BrowserProfileListItem>(profile: T, event: ProfileEvent): T {
  if (profile.id !== event.profile_id) return profile;
  const checked = event.type === "profile.session_checked" && event.checked_at ? { session_checked_at: event.checked_at } : {};
  return { ...profile, status: event.status, ...checked };
}

/** Patch status in place for an instant UI, then refetch what the event cannot carry. */
export function applyProfileEvent(client: QueryClient, event: ProfileEvent): void {
  client.setQueriesData<BrowserProfileListItem[]>({ queryKey: profileKeys.lists() }, (old) =>
    old?.map((profile) => patchProfile(profile, event)));
  client.setQueryData<BrowserProfileDetail>(profileKeys.detail(event.profile_id), (old) => (old ? patchProfile(old, event) : old));
  void client.invalidateQueries({ queryKey: profileKeys.concurrency() });
  if (event.type === "profile.lease_changed") return;
  // Filtered lists (e.g. needs_login for the sidebar badge) and session_ok/history need the server.
  void client.invalidateQueries({ queryKey: profileKeys.lists() });
  void client.invalidateQueries({ queryKey: profileKeys.detail(event.profile_id) });
}

export function applyHostEvent(client: QueryClient, event: HostEvent): void {
  client.setQueryData<BrowserHostOut[]>(profileKeys.hosts(), (old) =>
    old?.map((host) => (host.id === event.host_id ? { ...host, status: event.status, running: event.running, capacity: event.capacity } : host)));
}

/** human_task.*: refresh task lists (and profile open-task counts); toast new remote-browser work. */
export function applyHumanTaskEvent(client: QueryClient, event: HumanTaskEvent): EventNotice | null {
  void client.invalidateQueries({ queryKey: ["human-tasks"] });
  if (event.browser_profile_id) void client.invalidateQueries({ queryKey: profileKeys.lists() });
  const title = VNC_TASK_TITLE[event.kind];
  if (event.type !== "human_task.opened" || !title) return null;
  return {
    level: "warning",
    title,
    description: "Mở “Việc chờ người” để nhận việc và xử lý trong trình duyệt từ xa.",
    id: `human-task-${event.task_id}`,
  };
}
