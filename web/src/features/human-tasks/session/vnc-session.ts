import { ApiError } from "@/api/problem";
import type { VncClaim } from "@/api/types";
import { backoffDelay } from "@/features/events/backoff";
import type { VncConnection, VncConnector } from "@/lib/novnc";

/**
 * - claiming: asking the API for a (fresh, single-use) token
 * - connecting / connected: RFB handshake in progress / screen live
 * - reconnecting: the socket dropped; we re-claim and reconnect after a backoff
 * - unavailable: several attempts in a row failed (browser host down, or offline mock mode)
 * - failed: the API refused the claim (taken by someone else, task gone…); retrying will not help
 * - ended: stopped on purpose (resolved, released, expired, page left)
 */
export type VncStatus = "idle" | "claiming" | "connecting" | "connected" | "reconnecting" | "unavailable" | "failed" | "ended";

export interface VncSessionState {
  status: VncStatus;
  claim: VncClaim | null;
  /** Vietnamese message for `failed`, or the last connection problem for `unavailable`. */
  error: string | null;
  /** Consecutive failed attempts since the last successful connection. */
  failures: number;
}

export interface VncSessionOptions {
  target: HTMLElement;
  claim: () => Promise<VncClaim>;
  connector: VncConnector;
  wsUrl: (claim: VncClaim) => string;
  onState: (state: VncSessionState) => void;
  /** Consecutive failures before giving up with `unavailable` (default 4). */
  maxFailures?: number;
  retryDelay?: (attempt: number) => number;
}

export const INITIAL_VNC_STATE: VncSessionState = { status: "idle", claim: null, error: null, failures: 0 };

const DEFAULT_MAX_FAILURES = 4;

/** 4xx from claim means the task is not ours to open (taken, expired, gone): stop retrying. */
function terminalClaimError(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status >= 500) return null;
  if (error.code === "ALREADY_CLAIMED") {
    const who = typeof error.extra.claimed_by_name === "string" ? error.extra.claimed_by_name : "người khác";
    return `Việc này đang được ${who} xử lý.`;
  }
  return error.message;
}

/**
 * One remote-browser session for a human task. The VNC token is single-use, so every
 * (re)connection starts with a new claim; the same user re-claiming gets a fresh token.
 */
export class VncSession {
  private state: VncSessionState = INITIAL_VNC_STATE;
  private connection: VncConnection | null = null;
  private generation = 0;
  private stopped = true;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** While resolve/release is in flight the server may close the socket on purpose: do not reconnect. */
  private holding = false;
  private droppedWhileHolding = false;

  constructor(private readonly options: VncSessionOptions) {}

  get snapshot(): VncSessionState {
    return this.state;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.set({ failures: 0, error: null });
    void this.connect();
  }

  /** Manual "Thử kết nối lại" after `unavailable`/`failed`: resets the failure count. */
  retry(): void {
    this.halt();
    this.stopped = false;
    this.set({ failures: 0, error: null });
    void this.connect();
  }

  /** Stop for good (resolved / released / expired / unmount). */
  stop(): void {
    if (this.stopped && this.state.status === "ended") return;
    this.halt();
    this.set({ status: "ended" });
  }

  focus(): void {
    this.connection?.focus();
  }

  /** Before POST resolve/release: a server-side close is then expected, not a failure. */
  hold(): void {
    this.holding = true;
    this.droppedWhileHolding = false;
  }

  /** The API said keep_open (or the call failed): reconnect if the socket closed meanwhile. */
  resume(): void {
    this.holding = false;
    if (!this.droppedWhileHolding || this.stopped) return;
    this.droppedWhileHolding = false;
    this.generation += 1;
    void this.connect();
  }

  private halt(): void {
    this.stopped = true;
    this.holding = false;
    this.droppedWhileHolding = false;
    this.generation += 1;
    clearTimeout(this.retryTimer);
    const connection = this.connection;
    this.connection = null;
    connection?.disconnect();
  }

  private set(patch: Partial<VncSessionState>): void {
    this.state = { ...this.state, ...patch };
    this.options.onState(this.state);
  }

  private isCurrent(generation: number): boolean {
    return !this.stopped && generation === this.generation;
  }

  private async connect(): Promise<void> {
    const generation = this.generation;
    this.set({ status: this.state.failures > 0 ? "reconnecting" : "claiming" });
    let claim: VncClaim;
    try {
      claim = await this.options.claim();
    } catch (error) {
      if (!this.isCurrent(generation)) return;
      const terminal = terminalClaimError(error);
      if (terminal) {
        this.stopped = true;
        this.set({ status: "failed", error: terminal });
        return;
      }
      this.fail(generation, "Không lấy được mã kết nối.");
      return;
    }
    if (!this.isCurrent(generation)) return;
    this.set({ status: this.state.failures > 0 ? "reconnecting" : "connecting", claim });
    try {
      const connection = await this.options.connector(this.options.target, this.options.wsUrl(claim), {
        onConnect: () => {
          if (this.isCurrent(generation)) this.set({ status: "connected", failures: 0, error: null });
        },
        onDisconnect: (info) => {
          if (!this.isCurrent(generation)) return;
          this.connection = null;
          if (this.holding) {
            this.droppedWhileHolding = true;
            this.generation = generation + 1;
            this.set({ status: "ended" });
            return;
          }
          this.fail(generation, info.reason ? `Mất kết nối (${info.reason}).` : "Mất kết nối tới trình duyệt từ xa.");
        },
      });
      if (this.isCurrent(generation)) this.connection = connection;
      else connection.disconnect();
    } catch (error) {
      const reason = error instanceof Error && error.message ? ` (${error.message})` : "";
      if (this.isCurrent(generation)) this.fail(generation, `Không mở được khung trình duyệt từ xa${reason}.`);
    }
  }

  private fail(generation: number, message: string): void {
    this.generation = generation + 1;
    const failures = this.state.failures + 1;
    const max = this.options.maxFailures ?? DEFAULT_MAX_FAILURES;
    if (failures >= max) {
      this.stopped = true;
      this.set({ status: "unavailable", failures, error: message });
      return;
    }
    this.set({ status: "reconnecting", failures, error: message });
    const delay = (this.options.retryDelay ?? backoffDelay)(failures - 1);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.connect(), delay);
  }
}
