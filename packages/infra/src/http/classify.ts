/**
 * Maps a fetch outcome to what the job does next (SAD 04 §4.4 retry table): retry with backoff,
 * `blocked` (never retried automatically, the page is kept as evidence), or a final error.
 */
import type { FetchError, FetchedPage } from "./fetcher.ts";

export type ReasonCode =
  | "HTTP_4XX"
  | "HTTP_5XX"
  | "TIMEOUT"
  | "DNS"
  | "TLS"
  | "RATE_LIMITED"
  | "CAPTCHA"
  | "LOGIN_REQUIRED"
  | "BLOCKED_DESTINATION";

export type FetchVerdict =
  | { readonly kind: "ok" }
  | { readonly kind: "retry"; readonly reason: ReasonCode; readonly retryAfterS: number | null }
  | { readonly kind: "blocked"; readonly reason: ReasonCode }
  | { readonly kind: "dead"; readonly reason: ReasonCode };

/** Markers of anti-bot interstitials; matched on the final URL, the `<title>` and short pages only. */
export const DEFAULT_BLOCK_MARKERS: readonly string[] = [
  "安全验证", "访问验证", "人机验证", "滑动验证", "请完成验证", "验证码校验", "访问过于频繁", "_____tmd_____", "/punish",
  "captcha", "access denied", "attention required", "cf-chl", "just a moment",
];
export const DEFAULT_LOGIN_MARKERS: readonly string[] = ["login.", "passport.", "/login", "请登录", "登录后"];
const SHORT_PAGE_CHARS = 3_000;
const TITLE = /<title[^>]*>([^<]{0,300})<\/title>/i;

export interface ClassifyOptions {
  readonly blockMarkers?: readonly string[];
  readonly loginMarkers?: readonly string[];
  readonly now?: Date;
}

/** `Retry-After` as seconds (number or HTTP date), or null. */
export function retryAfterSeconds(value: string | undefined, now: Date = new Date()): number | null {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim());
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - now.getTime()) / 1_000));
}

function contains(haystack: string, markers: readonly string[]): boolean {
  const lower = haystack.toLowerCase();
  return markers.some((marker) => lower.includes(marker.toLowerCase()));
}

/** `text` is the decoded body (HTML); only its title and, for short pages, its whole content are inspected. */
export function classifyResponse(page: Pick<FetchedPage, "status" | "finalUrl" | "headers">, text: string, options: ClassifyOptions = {}): FetchVerdict {
  const block = options.blockMarkers ?? DEFAULT_BLOCK_MARKERS;
  const login = options.loginMarkers ?? DEFAULT_LOGIN_MARKERS;
  const surface = `${page.finalUrl}\n${TITLE.exec(text)?.[1] ?? ""}${text.length <= SHORT_PAGE_CHARS ? `\n${text}` : ""}`;
  const challenged = contains(surface, block);
  const { status } = page;

  if (status >= 200 && status < 300) {
    if (challenged) return { kind: "blocked", reason: "CAPTCHA" };
    if (contains(page.finalUrl, login)) return { kind: "blocked", reason: "LOGIN_REQUIRED" };
    return { kind: "ok" };
  }
  if (status === 429) return { kind: "retry", reason: "RATE_LIMITED", retryAfterS: retryAfterSeconds(page.headers["retry-after"], options.now) };
  if (status === 408) return { kind: "retry", reason: "TIMEOUT", retryAfterS: null };
  if (status === 401 || status === 403) return { kind: "blocked", reason: challenged ? "CAPTCHA" : "HTTP_4XX" };
  if (status >= 500) return { kind: "retry", reason: "HTTP_5XX", retryAfterS: retryAfterSeconds(page.headers["retry-after"], options.now) };
  return { kind: "dead", reason: "HTTP_4XX" };
}

export function classifyFetchError(error: FetchError): FetchVerdict {
  switch (error.code) {
    case "TIMEOUT":
      return { kind: "retry", reason: "TIMEOUT", retryAfterS: null };
    case "NETWORK":
      return { kind: "retry", reason: "HTTP_5XX", retryAfterS: null };
    case "DNS_TEMPORARY":
      return { kind: "retry", reason: "DNS", retryAfterS: null };
    case "DNS":
      return { kind: "dead", reason: "DNS" };
    case "TLS":
      return { kind: "dead", reason: "TLS" };
    case "BLOCKED_DESTINATION":
      return { kind: "dead", reason: "BLOCKED_DESTINATION" };
    default:
      return { kind: "dead", reason: "HTTP_4XX" };
  }
}
