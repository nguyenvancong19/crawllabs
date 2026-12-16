import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ResilientEventStream, type EventSourceLike, type StreamStatus } from "../event-stream";

class FakeSource implements EventSourceLike {
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  private listeners = new Map<string, Array<(event: MessageEvent<string>) => void>>();

  constructor(readonly url: string) {}

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.onopen?.(new Event("open"));
  }

  fail(): void {
    this.onerror?.(new Event("error"));
  }

  emit(type: string, data: string, lastEventId = ""): void {
    const event = new MessageEvent<string>(type, { data, lastEventId });
    this.listeners.get(type)?.forEach((listener) => listener(event));
  }
}

function setup(getTicket = vi.fn<() => Promise<string>>()) {
  let n = 0;
  getTicket.mockImplementation(async () => `t${++n}`);
  const sources: FakeSource[] = [];
  const statuses: StreamStatus[] = [];
  const messages: Array<[string, string]> = [];
  const stream = new ResilientEventStream({
    path: "/api/v1/runs/12/events",
    eventTypes: ["run.progress"],
    getTicket,
    createSource: (url) => {
      const source = new FakeSource(url);
      sources.push(source);
      return source;
    },
    onMessage: (name, data) => messages.push([name, data]),
    onStatus: (status) => statuses.push(status),
  });
  return { stream, sources, statuses, messages, getTicket };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("ResilientEventStream", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("connects with a fresh ticket and forwards named events", async () => {
    const { stream, sources, statuses, messages } = setup();
    stream.start();
    await flush();

    expect(sources[0]!.url).toBe("/api/v1/runs/12/events?ticket=t1");
    sources[0]!.open();
    sources[0]!.emit("run.progress", '{"run_id":12}', "41");

    expect(statuses).toEqual(["connecting", "live"]);
    expect(messages).toEqual([["run.progress", '{"run_id":12}']]);
    expect(stream.lastSeenEventId).toBe("41");
    stream.stop();
  });

  it("on error closes the source and reconnects with a NEW ticket and last_event_id", async () => {
    const { stream, sources, getTicket } = setup();
    stream.start();
    await flush();
    sources[0]!.open();
    sources[0]!.emit("run.progress", "{}", "99");
    sources[0]!.fail();

    expect(sources[0]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(sources).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(getTicket).toHaveBeenCalledTimes(2);
    expect(sources[1]!.url).toBe("/api/v1/runs/12/events?ticket=t2&last_event_id=99");
    stream.stop();
  });

  it("backs off 1s → 2s → 5s while failures continue and resets after a successful open", async () => {
    const { stream, sources } = setup();
    stream.start();
    await flush();

    sources[0]!.fail();
    await vi.advanceTimersByTimeAsync(1_000);
    sources[1]!.fail();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(sources).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    sources[2]!.fail();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(sources).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(sources).toHaveLength(4);

    sources[3]!.open();
    sources[3]!.fail();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sources).toHaveLength(5);
    stream.stop();
  });

  it("retries when fetching the ticket fails", async () => {
    const getTicket = vi.fn<() => Promise<string>>();
    const { stream, sources, statuses } = setup(getTicket);
    getTicket.mockRejectedValueOnce(new Error("503"));
    stream.start();
    await flush();
    expect(sources).toHaveLength(0);
    expect(statuses).toContain("reconnecting");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(sources).toHaveLength(1);
    stream.stop();
  });

  it("treats 45s of silence as a dead connection", async () => {
    const { stream, sources } = setup();
    stream.start();
    await flush();
    sources[0]!.open();
    await vi.advanceTimersByTimeAsync(30_000);
    sources[0]!.emit("run.progress", "{}");
    await vi.advanceTimersByTimeAsync(44_999);
    expect(sources[0]!.closed).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(sources[0]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sources).toHaveLength(2);
    stream.stop();
  });

  it("stop() closes the source and cancels a pending reconnect", async () => {
    const { stream, sources } = setup();
    stream.start();
    await flush();
    sources[0]!.fail();
    stream.stop();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(sources).toHaveLength(1);
  });

  it("ignores a ticket that arrives after stop()", async () => {
    let resolve: (value: string) => void = () => undefined;
    const getTicket = vi.fn(() => new Promise<string>((r) => { resolve = r; }));
    const sources: FakeSource[] = [];
    const stream = new ResilientEventStream({
      path: "/api/v1/events", eventTypes: [], getTicket,
      createSource: (url) => { const s = new FakeSource(url); sources.push(s); return s; },
      onMessage: () => undefined, onStatus: () => undefined,
    });
    stream.start();
    stream.stop();
    resolve("late");
    await flush();

    expect(sources).toHaveLength(0);
  });
});
