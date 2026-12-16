import { backoffDelay, STALE_AFTER_MS } from "./backoff";

export type StreamStatus = "connecting" | "live" | "reconnecting";

/** The subset of EventSource the stream needs; lets tests inject a fake. */
export interface EventSourceLike {
  onopen: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  close(): void;
}

export interface EventStreamOptions {
  /** e.g. `/api/v1/runs/12/events` or `/api/v1/events`. */
  path: string;
  eventTypes: readonly string[];
  /** Fetches a fresh single-use ticket (POST /events/ticket). */
  getTicket: () => Promise<string>;
  createSource: (url: string) => EventSourceLike;
  onMessage: (eventName: string, data: string) => void;
  onStatus: (status: StreamStatus) => void;
}

/** Named heartbeat events, in case the server ever sends them instead of `: ping` comments. */
const HEARTBEAT_EVENTS = ["ping", "heartbeat"];

/**
 * EventSource wrapper for single-use tickets: the browser's built-in reconnect would replay the
 * consumed ticket, so on any error we close the source ourselves and reconnect with a NEW ticket
 * plus `last_event_id`, backing off 1s → 2s → 5s … 30s. A watchdog treats 45s of silence as dead.
 */
export class ResilientEventStream {
  private source: EventSourceLike | null = null;
  private attempt = 0;
  private lastEventId: string | null = null;
  private stopped = true;
  private generation = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: EventStreamOptions) {}

  get lastSeenEventId(): string | null {
    return this.lastEventId;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.options.onStatus("connecting");
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.generation += 1;
    this.teardown();
    clearTimeout(this.retryTimer);
  }

  buildUrl(ticket: string): string {
    const params = new URLSearchParams({ ticket });
    if (this.lastEventId) params.set("last_event_id", this.lastEventId);
    return `${this.options.path}?${params.toString()}`;
  }

  private async connect(): Promise<void> {
    const generation = this.generation;
    let ticket: string;
    try {
      ticket = await this.options.getTicket();
    } catch {
      if (generation === this.generation) this.scheduleReconnect();
      return;
    }
    if (this.stopped || generation !== this.generation) return;
    const source = this.options.createSource(this.buildUrl(ticket));
    this.source = source;
    source.onopen = () => {
      this.attempt = 0;
      this.armWatchdog();
      this.options.onStatus("live");
    };
    source.onerror = () => this.handleFailure();
    const listen = (name: string) => source.addEventListener(name, (event) => this.handleEvent(name, event));
    [...this.options.eventTypes, "message"].forEach(listen);
    HEARTBEAT_EVENTS.forEach((name) => source.addEventListener(name, () => this.armWatchdog()));
    this.armWatchdog();
  }

  private handleEvent(name: string, event: MessageEvent<string>): void {
    if (event.lastEventId) this.lastEventId = event.lastEventId;
    this.armWatchdog();
    this.options.onMessage(name, event.data);
  }

  private handleFailure(): void {
    if (this.stopped) return;
    this.generation += 1;
    this.teardown();
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    const delay = backoffDelay(this.attempt);
    this.attempt += 1;
    this.options.onStatus("reconnecting");
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.connect(), delay);
  }

  private armWatchdog(): void {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.handleFailure(), STALE_AFTER_MS);
  }

  private teardown(): void {
    clearTimeout(this.watchdog);
    if (this.source) {
      this.source.onopen = null;
      this.source.onerror = null;
      this.source.close();
      this.source = null;
    }
  }
}
