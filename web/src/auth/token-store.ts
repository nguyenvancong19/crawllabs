import type { TokenResponse, UserOut } from "@/api/types";

export interface Session {
  accessToken: string;
  expiresAt: number;
  user: UserOut;
}

type Listener = (session: Session | null) => void;
type ChannelMessage = { type: "session"; session: Session } | { type: "logout" };

const REFRESH_URL = "/api/v1/auth/refresh";
const LOCK_NAME = "sourcinghub-auth-refresh";
const CHANNEL_NAME = "sourcinghub-auth";
const REFRESH_LEAD_MS = 60_000;

/**
 * Access token lives in memory only (never localStorage). The refresh token is an HttpOnly cookie.
 * Refresh is single-flight within a tab, serialised across tabs with Web Locks, and the new
 * session is shared through BroadcastChannel so a rotated refresh token is never reused.
 */
class TokenStore {
  private session: Session | null = null;
  private listeners = new Set<Listener>();
  private inflight: Promise<Session | null> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private channel: BroadcastChannel | null =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL_NAME);

  constructor(private readonly fetchImpl: typeof fetch = (...args) => fetch(...args)) {
    this.channel?.addEventListener("message", (event: MessageEvent<ChannelMessage>) => {
      this.publish(event.data.type === "session" ? event.data.session : null, false);
    });
  }

  get current(): Session | null {
    return this.session;
  }

  get accessToken(): string | null {
    return this.session?.accessToken ?? null;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setFromResponse(response: TokenResponse): Session {
    const session = toSession(response);
    this.publish(session, true);
    return session;
  }

  clear(broadcast = true): void {
    this.publish(null, broadcast);
  }

  refresh(): Promise<Session | null> {
    if (!this.inflight) {
      const before = this.session?.accessToken;
      this.inflight = this.withLock(() => this.doRefresh(before)).finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async doRefresh(tokenBeforeLock: string | undefined): Promise<Session | null> {
    if (this.session && this.session.accessToken !== tokenBeforeLock) {
      return this.session; // another tab refreshed while we waited for the lock
    }
    const response = await this.fetchImpl(REFRESH_URL, { method: "POST", credentials: "same-origin" });
    if (!response.ok) {
      this.clear();
      return null;
    }
    return this.setFromResponse((await response.json()) as TokenResponse);
  }

  private withLock<T>(task: () => Promise<T>): Promise<T> {
    const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
    // The lock callback returns a promise; the lock API resolves it, so the cast is sound.
    return locks ? (locks.request(LOCK_NAME, task) as Promise<T>) : task();
  }

  private publish(session: Session | null, broadcast: boolean): void {
    this.session = session;
    clearTimeout(this.timer);
    if (session) {
      const delay = Math.max(0, session.expiresAt - Date.now() - REFRESH_LEAD_MS);
      this.timer = setTimeout(() => void this.refresh(), delay);
    }
    if (broadcast) {
      this.channel?.postMessage(session ? { type: "session", session } : { type: "logout" });
    }
    this.listeners.forEach((listener) => listener(session));
  }
}

export function toSession(response: TokenResponse, now = Date.now()): Session {
  return { accessToken: response.access_token, expiresAt: now + response.expires_in * 1000, user: response.user };
}

export function createTokenStore(fetchImpl?: typeof fetch): TokenStore {
  return new TokenStore(fetchImpl);
}

export type { TokenStore };
export const tokenStore = createTokenStore();
