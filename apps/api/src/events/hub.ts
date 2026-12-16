/**
 * Realtime fan-out (SAD 08 §8.4): one dedicated connection LISTENs on `run_events` (the trigger on
 * `run_event` NOTIFYs the new id inside the writer's transaction), loads each event once, brings
 * it to the SSE contract and hands it to every open stream. Replay after a reconnect reads the same
 * table, so live and replayed events look identical.
 */
import { SseEventData } from "@sourcinghub/contracts";
import { eventById, getRunView, type Db, type RunView, type StoredEvent } from "@sourcinghub/db";
import type pg from "pg";

import { progressOut } from "../handlers/runs.ts";

export interface HubEvent {
  readonly id: number;
  readonly runId: number | null;
  readonly ownerId?: number | null;
  readonly type: string;
  readonly data: Readonly<Record<string, unknown>>;
}

type Listener = (event: HubEvent) => void;

const RECONNECT_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

/** Run lookups shared by the events of one replay batch (avoids one query per event). */
export type RunCache = Map<number, Promise<RunView | null>>;

/** Run events carry the run's current progress (workers only write status/ids). */
async function enrich(db: Db, event: StoredEvent, cache?: RunCache): Promise<Record<string, unknown>> {
  const data: Record<string, unknown> = { ...event.payload, type: event.type };
  if ((event.type === "run.status_changed" || event.type === "run.progress" || event.type === "query.updated") && event.runId !== null) {
    let lookup = cache?.get(event.runId);
    if (!lookup) {
      lookup = getRunView(db, event.runId);
      cache?.set(event.runId, lookup);
    }
    const run = await lookup;
    if (run) {
      data.progress = progressOut(run);
      if (event.type === "run.status_changed" && run.failureReason && data.failure_reason === undefined) data.failure_reason = run.failureReason;
    }
  }
  return data;
}

/** The event in its contract shape, or null when it does not match (it is then not streamed). */
export async function toHubEvent(db: Db, event: StoredEvent, cache?: RunCache): Promise<HubEvent | null> {
  const parsed = SseEventData.safeParse(await enrich(db, event, cache));
  if (!parsed.success) return null;
  let ownerId: number | null = null;
  if (event.runId !== null) {
    let run = cache?.get(event.runId);
    if (!run) { run = getRunView(db, event.runId); cache?.set(event.runId, run); }
    ownerId = (await run)?.createdBy ?? null;
  }
  return { id: event.id, runId: event.runId, ownerId, type: event.type, data: parsed.data as Record<string, unknown> };
}

export class EventHub {
  private readonly listeners = new Set<Listener>();
  private client: pg.PoolClient | null = null;
  private closed = false;
  private attempt = 0;

  constructor(
    private readonly pool: pg.Pool,
    private readonly db: Db,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  async start(): Promise<void> {
    this.closed = false;
    await this.connect();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get size(): number {
    return this.listeners.size;
  }

  private readonly streamsByUser = new Map<number, number>();

  /** Reserves one of a user's concurrent streams; false when the cap is reached. */
  acquireStream(userId: number, max: number): boolean {
    const open = this.streamsByUser.get(userId) ?? 0;
    if (open >= max) return false;
    this.streamsByUser.set(userId, open + 1);
    return true;
  }

  releaseStream(userId: number): void {
    const open = (this.streamsByUser.get(userId) ?? 1) - 1;
    if (open <= 0) this.streamsByUser.delete(userId);
    else this.streamsByUser.set(userId, open);
  }

  async close(): Promise<void> {
    this.closed = true;
    const client = this.client;
    this.client = null;
    if (client) {
      await client.query("UNLISTEN run_events").catch(() => undefined);
      client.release();
    }
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    try {
      const client = await this.pool.connect();
      client.on("notification", (message) => void this.onNotify(message.payload));
      client.on("error", (error) => this.reconnect(client, error));
      await client.query("LISTEN run_events");
      this.client = client;
      this.attempt = 0;
    } catch (error) {
      this.reconnect(null, error as Error);
    }
  }

  private reconnect(client: pg.PoolClient | null, error: Error): void {
    if (client) {
      if (this.client === client) this.client = null;
      client.release(error);
    }
    if (this.closed) return;
    const delay = RECONNECT_MS[Math.min(this.attempt++, RECONNECT_MS.length - 1)]!;
    this.log(`event hub: LISTEN connection lost (${error.message}); reconnecting in ${delay} ms`);
    setTimeout(() => void this.connect(), delay).unref();
  }

  private async onNotify(payload: string | undefined): Promise<void> {
    const id = Number(payload);
    if (!Number.isInteger(id) || this.listeners.size === 0) return;
    try {
      const stored = await eventById(this.db, id);
      const event = stored && (await toHubEvent(this.db, stored));
      if (!event) return;
      for (const listener of this.listeners) listener(event);
    } catch (error) {
      this.log(`event hub: event ${id} not delivered: ${(error as Error).message}`);
    }
  }
}
