/** Server-sent events and the noVNC forward-auth hook. */
import { z } from "zod";

import { EventTicket } from "../auth.ts";
import { SseEventData } from "../events.ts";
import { operations } from "../operation.ts";
import { id, pathOf } from "./params.ts";

const SSE = "text/event-stream";
const SSE_NOTE = "`text/event-stream`. Mỗi message: `id` = run_event.id, `event` = type, `data` = JSON.";
const resumeQuery = z.object({
  ticket: z.string().optional(),
  last_event_id: z.int().optional().describe("Dùng khi kết nối bằng ticket"),
});
const resumeHeader = z.object({ "last-event-id": z.string().optional() });

export const eventOperations = operations("events", [
  {
    operationId: "create_event_ticket",
    method: "post",
    path: "/events/ticket",
    minRole: "viewer",
    status: 201,
    response: EventTicket,
  },
  {
    operationId: "stream_events",
    method: "get",
    path: "/events",
    minRole: "viewer",
    query: resumeQuery.extend({ run_id: z.int().optional() }),
    headers: resumeHeader,
    response: SseEventData,
    responseMediaType: SSE,
    responseNotes: { 200: SSE_NOTE },
  },
  {
    operationId: "stream_run_events",
    method: "get",
    path: "/runs/{run_id}/events",
    minRole: "viewer",
    params: pathOf({ run_id: id() }),
    query: resumeQuery,
    headers: resumeHeader,
    response: SseEventData,
    responseMediaType: SSE,
    responseNotes: { 200: SSE_NOTE },
  },
  {
    operationId: "authorize_vnc",
    method: "get",
    path: "/vnc/authorize",
    minRole: "public",
    status: 204,
    query: z.object({ token: z.string().min(16) }),
    extensions: { "x-internal": "Caddy forward_auth; trả header X-VNC-Grant" },
  },
]);
