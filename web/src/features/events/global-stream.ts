import { ResilientEventStream, type EventSourceLike, type StreamStatus } from "./event-stream";
import { SSE_EVENT_TYPES } from "./event-types";

type Listener = {
  onStatus: (status: StreamStatus) => void;
  onMessage: (name: string, raw: string) => void;
};

interface Hub {
  stream: ResilientEventStream;
  listeners: Set<Listener>;
  status: StreamStatus;
}

let hub: Hub | null = null;

/**
 * One `/api/v1/events` connection shared by every global subscriber (app shell, pages), so a new
 * human task is toasted once and the browser keeps a single SSE socket. The first listener
 * opens it, the last one closes it. Messages go to the first listener only (one cache, one toast).
 */
export function subscribeGlobalEvents(
  listener: Listener,
  deps: { getTicket: () => Promise<string>; createSource: (url: string) => EventSourceLike },
): () => void {
  if (!hub) {
    const listeners = new Set<Listener>();
    const created: Hub = {
      listeners,
      status: "connecting",
      stream: new ResilientEventStream({
        path: "/api/v1/events",
        eventTypes: SSE_EVENT_TYPES,
        getTicket: deps.getTicket,
        createSource: deps.createSource,
        onStatus: (status) => {
          created.status = status;
          listeners.forEach((l) => l.onStatus(status));
        },
        onMessage: (name, raw) => listeners.values().next().value?.onMessage(name, raw),
      }),
    };
    hub = created;
    created.listeners.add(listener);
    created.stream.start();
  } else {
    hub.listeners.add(listener);
    listener.onStatus(hub.status);
  }
  const owner = hub;
  return () => {
    owner.listeners.delete(listener);
    if (owner.listeners.size > 0) return;
    owner.stream.stop();
    if (hub === owner) hub = null;
  };
}
