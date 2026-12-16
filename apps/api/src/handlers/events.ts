/**
 * SSE endpoints (SAD 08 §8.4): `/events` (global, optionally one run) and `/runs/{id}/events`.
 * Resume with `Last-Event-ID` or `?last_event_id=`; without either the stream starts at "now".
 * Live events are buffered while the backlog is replayed, so nothing falls between the two.
 */
import { getUser, eventsAfter, getRunView, latestEventId } from "@sourcinghub/db";
import type { FastifyReply, FastifyRequest } from "fastify";

import { currentUser } from "../auth/authorize.ts";
import type { AppContext } from "../context.ts";
import { toHubEvent, type HubEvent, type RunCache } from "../events/hub.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { notFound } from "./format.ts";

const HEARTBEAT_MS = 20_000;
const RETRY_MS = 3_000;

interface StreamScope {
  readonly runId: number | null;
  /** `query.updated` is per-query noise: only on run-scoped streams. */
  readonly includeQueries: boolean;
}

const wanted = (scope: StreamScope, event: HubEvent) =>
  (scope.runId === null || event.runId === scope.runId) && (scope.includeQueries || event.type !== "query.updated");

function frame(event: HubEvent): string {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

function resumeFrom(request: FastifyRequest): number | null {
  const header = (request.headers as { "last-event-id"?: string })["last-event-id"];
  const query = (request.query as { last_event_id?: number }).last_event_id;
  const value = header !== undefined && /^\d+$/.test(header) ? Number(header) : query;
  return value !== undefined && Number.isInteger(value) && value >= 0 ? value : null;
}

const MAX_STREAMS_PER_USER = 10;
/** A client this far behind is dropped; it resumes from its Last-Event-ID when it reconnects. */
const MAX_BUFFERED_BYTES = 1024 * 1024;
const REPLAY_PAGE = 1_000;
const MAX_REPLAY = 20_000;
const MAX_REMEMBERED_IDS = 50_000;

async function stream(ctx: AppContext, request: FastifyRequest, reply: FastifyReply, scope: StreamScope): Promise<void> {
  const user = currentUser(request);
  if (!ctx.events.acquireStream(user.id, MAX_STREAMS_PER_USER)) {
    throw new ApiError(429, `Đã mở tối đa ${MAX_STREAMS_PER_USER} kết nối cập nhật trực tiếp.`, "TOO_MANY_STREAMS");
  }
  const raw = reply.raw;
  let closed = false;
  let unsubscribe = () => {};
  const timers: { heartbeat?: ReturnType<typeof setInterval> } = {};
  // Registered before any await: a client that leaves early must still release everything.
  raw.once("close", () => {
    closed = true;
    clearInterval(timers.heartbeat);
    unsubscribe();
    ctx.events.releaseStream(user.id);
  });
  const write = (chunk: string) => {
    if (closed || raw.destroyed) return;
    if (!raw.write(chunk) && raw.writableLength > MAX_BUFFERED_BYTES) raw.destroy();
  };

  const resume = resumeFrom(request);
  // Ids are allocated at insert but become visible at commit, so a lower id can arrive after a higher
  // one: de-duplicate by id instead of dropping everything below the highest id sent.
  const floor = resume ?? (await latestEventId(ctx.db));
  const sent = new Set<number>();
  let replaying = true;
  const pending: HubEvent[] = [];
  const send = (event: HubEvent) => {
    if ((user.role === "admin") !== (event.runId === null)) return;
    if (event.id <= floor || sent.has(event.id) || !wanted(scope, event) || (event.runId !== null && event.ownerId !== user.id)) return;
    sent.add(event.id);
    if (sent.size > MAX_REMEMBERED_IDS) sent.delete(sent.values().next().value!);
    write(frame(event));
  };
  if (!closed) unsubscribe = ctx.events.subscribe((event) => (replaying ? pending.push(event) : send(event)));

  reply.hijack();
  if (closed) {
    raw.end();
    return;
  }
  raw.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  write(`retry: ${RETRY_MS}\n\n`);
  // A named event, not an SSE comment: EventSource never surfaces comments, so clients could not
  // tell an idle stream from a dead one.
  timers.heartbeat = setInterval(() => {
    void getUser(ctx.db, user.id).then(account => {
      if (!account?.isActive || account.role !== user.role) raw.destroy();
      else write("event: ping\ndata: {}\n\n");
    }).catch(() => raw.destroy());
  }, HEARTBEAT_MS);

  try {
    let cursor = resume;
    const runs: RunCache = new Map();
    for (let replayed = 0; cursor !== null && !closed && replayed < MAX_REPLAY; ) {
      const page = await eventsAfter(ctx.db, cursor, scope.runId, REPLAY_PAGE);
      for (const stored of page) {
        const event = await toHubEvent(ctx.db, stored, runs);
        if (event) send(event);
      }
      replayed += page.length;
      cursor = page.length === REPLAY_PAGE ? page.at(-1)!.id : null;
    }
  } catch (error) {
    request.log.warn({ err: error }, "SSE replay failed");
  } finally {
    replaying = false;
    for (const event of pending.splice(0)) send(event);
  }
}

export function eventHandlers(ctx: AppContext): Handlers {
  return {
    create_event_ticket: async (request) => {
      const issued = ctx.tickets.issue(currentUser(request).id);
      if (!issued) throw new ApiError(429, "Quá nhiều vé kết nối chưa dùng, thử lại sau một phút.", "TOO_MANY_TICKETS");
      return { ticket: issued.ticket, expires_at: issued.expiresAt.toISOString() };
    },

    stream_events: async (request, reply) => {
      const { run_id: runId } = request.query as { run_id?: number };
      await stream(ctx, request, reply, { runId: runId ?? null, includeQueries: runId !== undefined });
      return reply;
    },

    stream_run_events: async (request, reply) => {
      const { run_id: runId } = request.params as { run_id: number };
      if (!(await getRunView(ctx.db, runId))) notFound(`run #${runId}`);
      await stream(ctx, request, reply, { runId, includeQueries: true });
      return reply;
    },
  };
}
