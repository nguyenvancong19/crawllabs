import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";

import { tokenStore } from "@/auth/token-store";
import { api } from "@/api/client";
import { unwrap } from "@/api/problem";

import { applyEvent, type EventNotice } from "./apply-event";
import { ResilientEventStream, type StreamStatus } from "./event-stream";
import { parseEventData, SSE_EVENT_TYPES } from "./event-types";
import { subscribeGlobalEvents } from "./global-stream";

export type LiveStatus = StreamStatus | "unsupported" | "disabled";

async function fetchTicket(): Promise<string> {
  return unwrap(await api.POST("/api/v1/events/ticket")).ticket;
}

function showNotice(notice: EventNotice): void {
  const { downloadUrl } = notice;
  const options = {
    id: notice.id,
    description: notice.description,
    action: downloadUrl
      ? { label: "Tải xuống", onClick: () => window.open(downloadUrl, "_blank", "noopener,noreferrer") }
      : undefined,
  };
  toast[notice.level](notice.title, options);
}

const supported = (): boolean => typeof EventSource !== "undefined";
const subscribeSession = (listener: () => void) => tokenStore.subscribe(() => listener());
const userId = () => tokenStore.current?.user.id ?? null;
const createSource = (url: string) => new EventSource(url);

/**
 * Subscribe to live events for one run (`runId`) or globally (no runId) and keep the query
 * cache in sync. Global subscribers share one connection. Returns the connection status for
 * an aria-live indicator.
 */
export function useRunEvents({ runId, enabled = true }: { runId?: number; enabled?: boolean } = {}): LiveStatus {
  const client = useQueryClient();
  const accountId = useSyncExternalStore(subscribeSession, userId);
  const [status, setStatus] = useState<StreamStatus>("connecting");

  useEffect(() => {
    if (!enabled || !supported()) return;
    const onMessage = (name: string, raw: string) => {
      if (userId() !== accountId) return;
      const event = parseEventData(name, raw);
      if (!event) return;
      const notice = applyEvent(client, event);
      if (notice) showNotice(notice);
    };
    if (!runId) {
      return subscribeGlobalEvents({ onStatus: setStatus, onMessage }, { getTicket: fetchTicket, createSource });
    }
    const stream = new ResilientEventStream({
      path: `/api/v1/runs/${runId}/events`,
      eventTypes: SSE_EVENT_TYPES,
      getTicket: fetchTicket,
      createSource,
      onStatus: setStatus,
      onMessage,
    });
    stream.start();
    return () => stream.stop();
  }, [client, runId, enabled, accountId]);

  if (!enabled) return "disabled";
  if (!supported()) return "unsupported";
  return status;
}
