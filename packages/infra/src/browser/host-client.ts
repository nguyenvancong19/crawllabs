/**
 * Client of a browser host agent (plan v2 §5.6). The agent sits on the internal network; every call
 * carries the host's token, which the API/worker keep encrypted as provider secret
 * `browser-host:<id>` (the agent only knows its own copy from its environment).
 */
import { getHost, type Executor } from "@sourcinghub/db";

import type { SecretStore } from "../crypto/secret-box.ts";

export class HostError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "HostError";
  }
}

export interface AgentProfileState {
  readonly profile_id: number;
  readonly display_no: number;
  readonly started_at: string;
  readonly running: true;
}

export interface AgentStatus {
  readonly host_id: string;
  readonly version: string;
  readonly capacity: number;
  readonly profiles: readonly AgentProfileState[];
}

export interface SessionCheck {
  readonly logged_in: boolean;
  readonly captcha: boolean;
  readonly final_url: string;
  readonly note: string;
}

export interface CookieSummaryOut {
  readonly total: number;
  readonly domains: readonly { domain: string; count: number; httpOnly: number; session: number }[];
}

export interface Browser1688Page {
  readonly search_diagnostics?: {
    keyword_comparisons?: readonly { expected: string; actual: string; match: "exact" | "format" | "core" | "different" }[];
    method: "network" | "dom" | null;
    data_endpoints?: readonly string[];
    service_responses: number; matched_responses: number; mismatched_responses: number; invalid_responses: number;
    failed_requests: number; dom_cards: number; dom_links: number;
    dom_status: "not_checked" | "cards" | "unreadable" | "wrong_target" | "wrong_page";
    endpoints: readonly { endpoint: string; status: number; matched: boolean; match_reason?: string; parameter_source?: string }[];
  };
  readonly company_search?: {
    keyword: string; page: number; page_count: number | null; supplier_count: number;
    request_id: string | null; suppliers?: readonly unknown[]; method?: "network" | "dom";
  };
  readonly status: "ok" | "captcha" | "login_required" | "page_error" | "timeout" | "network_error";
  readonly reason?: string;
  readonly reason_code?: string;
  /** True only when normal handling has reached the human-intervention boundary. */
  readonly requires_human?: boolean;
  readonly final_url: string;
  readonly http_status: number;
  readonly html: string;
  readonly content_html?: string;
  readonly requested_url?: string;
  readonly links: readonly { url: string; text: string; context?: string; role?: "result" | "seller" | "profile" | "other" }[];
  readonly screenshot: string | null;
}

const TIMEOUT_MS = 45_000;

export const hostSecretName = (hostId: string) => `browser-host:${hostId}`;

export class BrowserHostClient {
  constructor(
    readonly hostId: string,
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  private async call<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = TIMEOUT_MS): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl.replace(/\/+$/, "")}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body !== undefined && { "content-type": "application/json" }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "error",
      });
    } catch (error) {
      throw new HostError(503, `Không kết nối được máy chủ trình duyệt "${this.hostId}": ${(error as Error).message}`);
    }
    const json = (await response.json().catch(() => ({}))) as { error?: string };
    if (!response.ok) throw new HostError(response.status, json.error ?? `Máy chủ trình duyệt trả lỗi HTTP ${response.status}`);
    return json as T;
  }

  status(): Promise<AgentStatus> {
    return this.call("GET", "/status", undefined, 5_000);
  }

  start(profileId: number, spec: { display_no: number; locale: string; timezone: string; window_size: string; start_url?: string | null }): Promise<AgentProfileState> {
    return this.call("POST", `/profiles/${profileId}/start`, spec);
  }

  stop(profileId: number): Promise<{ stopped: boolean }> {
    return this.call("POST", `/profiles/${profileId}/stop`, {});
  }

  checkSession(profileId: number, spec: { url: string; login_url_patterns: readonly string[]; captcha_url_patterns: readonly string[]; captcha_selectors: readonly string[] }): Promise<SessionCheck> {
    return this.call("POST", `/profiles/${profileId}/check-session`, spec, 60_000);
  }

  open(profileId: number, url: string): Promise<{ opened: boolean }> {
    return this.call("POST", `/profiles/${profileId}/open`, { url });
  }

  read1688(profileId: number, spec: { url: string; login_url_patterns: readonly string[]; captcha_url_patterns: readonly string[]; captcha_selectors: readonly string[]; company_search?: { keyword: string; page: number; identity?: { brands: string[][]; products: string[][]; modifiers: string[] } } }): Promise<Browser1688Page> {
    return this.call("POST", `/profiles/${profileId}/1688/read`, spec, 120_000);
  }

  cookies(profileId: number): Promise<CookieSummaryOut> {
    return this.call("GET", `/profiles/${profileId}/cookies/summary`);
  }

  /** WebSocket URL + headers of a profile's VNC or CDP bridge on the agent. */
  socket(kind: "vnc" | "cdp", profileId: number): { url: string; headers: Record<string, string> } {
    const url = new URL(`/${kind}/${profileId}`, this.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return { url: url.toString(), headers: { authorization: `Bearer ${this.token}` } };
  }
}

/** The client of a registered host, with its token from the secret store. */
export async function hostClient(db: Executor, secrets: SecretStore, hostId: string): Promise<BrowserHostClient> {
  const host = await getHost(db, hostId);
  if (!host) throw new HostError(404, `Chưa đăng ký máy chủ trình duyệt "${hostId}"`);
  const token = await secrets.get(hostSecretName(hostId));
  if (!token) throw new HostError(503, `Thiếu token của máy chủ trình duyệt "${hostId}" (chạy lại: make admin ARGS="host add …")`);
  return new BrowserHostClient(hostId, host.baseUrl, token);
}
