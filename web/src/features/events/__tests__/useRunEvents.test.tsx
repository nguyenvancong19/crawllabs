import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RunDetail } from "@/api/types";
import { runKeys } from "@/features/runs/keys";
import { toDetail } from "@/mocks/db";
import { RUNS } from "@/mocks/fixtures";

import { useRunEvents } from "../useRunEvents";

class StubEventSource {
  static instances: StubEventSource[] = [];
  onopen: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  listeners = new Map<string, (e: MessageEvent<string>) => void>();
  closed = false;
  constructor(readonly url: string) {
    StubEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, listener);
  }
  close() {
    this.closed = true;
  }
}

describe("useRunEvents", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    StubEventSource.instances = [];
  });

  it("is a no-op where EventSource is unavailable", () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useRunEvents({ runId: 12 }), { wrapper });
    expect(result.current).toBe("unsupported");
  });

  it("connects with a ticket, goes live and applies events to the cache", async () => {
    vi.stubGlobal("EventSource", StubEventSource);
    const client = new QueryClient();
    client.setQueryData(runKeys.detail(12), toDetail(RUNS[0]!));
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result, unmount } = renderHook(() => useRunEvents({ runId: 12 }), { wrapper });

    await waitFor(() => expect(StubEventSource.instances).toHaveLength(1));
    const source = StubEventSource.instances[0]!;
    expect(source.url).toMatch(/^\/api\/v1\/runs\/12\/events\?ticket=[0-9a-f-]{36}$/);

    act(() => source.onopen?.(new Event("open")));
    expect(result.current).toBe("live");

    const progress = { ...RUNS[0]!.progress, suppliers: 99 };
    act(() => source.listeners.get("run.progress")?.(new MessageEvent("run.progress", { data: JSON.stringify({ run_id: 12, progress }), lastEventId: "5" })));
    expect(client.getQueryData<RunDetail>(runKeys.detail(12))!.progress.suppliers).toBe(99);

    unmount();
    expect(source.closed).toBe(true);
  });
});
