import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import type { BrowserHostOut, BrowserProfileListItem } from "@/api/types";
import { profileKeys } from "@/features/browser-profiles/keys";
import { initialHosts, initialProfiles } from "@/mocks/fixtures-browser";

import { applyEvent } from "../apply-event";

function seeded() {
  const client = new QueryClient();
  client.setQueryData(profileKeys.list({}), initialProfiles());
  client.setQueryData(profileKeys.hosts(), initialHosts());
  return client;
}

describe("browser events", () => {
  it("profile.status_changed patches the cached lists immutably and refetches filtered ones", () => {
    const client = seeded();
    const before = client.getQueryData<BrowserProfileListItem[]>(profileKeys.list({}))!;
    const spy = vi.spyOn(client, "invalidateQueries");

    applyEvent(client, { type: "profile.status_changed", profile_id: 1, status: "ready" });

    const after = client.getQueryData<BrowserProfileListItem[]>(profileKeys.list({}))!;
    expect(after[0]!.status).toBe("ready");
    expect(before[0]!.status).toBe("needs_login");
    expect(after[1]).toBe(before[1]);
    expect(spy).toHaveBeenCalledWith({ queryKey: profileKeys.lists() });
  });

  it("profile.session_checked records the check time; lease_changed only refreshes concurrency", () => {
    const client = seeded();
    applyEvent(client, { type: "profile.session_checked", profile_id: 2, status: "busy", checked_at: "2026-10-12T10:00:00Z" });
    expect(client.getQueryData<BrowserProfileListItem[]>(profileKeys.list({}))![1]!.session_checked_at).toBe("2026-10-12T10:00:00Z");

    const spy = vi.spyOn(client, "invalidateQueries");
    applyEvent(client, { type: "profile.lease_changed", profile_id: 2, status: "busy", run_id: 12 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: profileKeys.concurrency() });
  });

  it("host.status_changed updates the host row", () => {
    const client = seeded();
    applyEvent(client, { type: "host.status_changed", host_id: "bh-02", status: "offline", running: 0, capacity: 2 });
    expect(client.getQueryData<BrowserHostOut[]>(profileKeys.hosts())![1]!.status).toBe("offline");
  });

  it("human_task.opened toasts once per login/captcha task; other task events stay silent", () => {
    const client = seeded();
    const spy = vi.spyOn(client, "invalidateQueries");

    const notice = applyEvent(client, { type: "human_task.opened", task_id: 41, kind: "captcha", browser_profile_id: 3 });
    expect(notice).toMatchObject({ level: "warning", title: "Cần giải xác minh (CAPTCHA) trên 1688", id: "human-task-41" });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["human-tasks"] });

    expect(applyEvent(client, { type: "human_task.opened", task_id: 42, kind: "registry_lookup" })).toBeNull();
    expect(applyEvent(client, { type: "human_task.resolved", task_id: 41, kind: "captcha" })).toBeNull();
  });
});
