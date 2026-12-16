import { afterEach, describe, expect, it, vi } from "vitest";

import type { EventSourceLike } from "../event-stream";
import { subscribeGlobalEvents } from "../global-stream";

class FakeSource implements EventSourceLike {
  onopen: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  listeners = new Map<string, (e: MessageEvent<string>) => void>();
  closed = false;
  addEventListener(type: string, listener: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, listener);
  }
  close() {
    this.closed = true;
  }
}

describe("subscribeGlobalEvents", () => {
  const sources: FakeSource[] = [];
  const deps = {
    getTicket: async () => "ticket",
    createSource: () => {
      const source = new FakeSource();
      sources.push(source);
      return source;
    },
  };
  afterEach(() => {
    sources.length = 0;
  });

  it("shares one connection, delivers each message once and closes with the last subscriber", async () => {
    const a = { onStatus: vi.fn(), onMessage: vi.fn() };
    const b = { onStatus: vi.fn(), onMessage: vi.fn() };
    const offA = subscribeGlobalEvents(a, deps);
    const offB = subscribeGlobalEvents(b, deps);
    await vi.waitFor(() => expect(sources).toHaveLength(1));

    sources[0]!.onopen?.(new Event("open"));
    expect(a.onStatus).toHaveBeenLastCalledWith("live");
    expect(b.onStatus).toHaveBeenLastCalledWith("live");

    sources[0]!.listeners.get("human_task.opened")?.(new MessageEvent("human_task.opened", { data: "{}" }));
    expect(a.onMessage).toHaveBeenCalledTimes(1);
    expect(b.onMessage).not.toHaveBeenCalled();

    offA();
    sources[0]!.listeners.get("human_task.opened")?.(new MessageEvent("human_task.opened", { data: "{}" }));
    expect(b.onMessage).toHaveBeenCalledTimes(1);
    expect(sources[0]!.closed).toBe(false);

    offB();
    expect(sources[0]!.closed).toBe(true);
  });
});
