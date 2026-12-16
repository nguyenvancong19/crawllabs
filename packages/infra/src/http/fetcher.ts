/**
 * HTTP fetcher for crawled sites (SAD 05 §5.2): http/https only, SSRF-guarded connections, manual
 * redirects (each hop re-checked, ≤ 5), one deadline for the whole chain (30 s), body cap (8 MB,
 * also after decompression). Never follows `meta refresh` or JavaScript; that is the renderer's job.
 */
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

import { Agent, request, type Dispatcher } from "undici";

import { proxyDispatcher, type ProxyEndpoint } from "./proxy.ts";

import { BlockedDestinationError, crawlerAddressPolicy, guardedLookup, resolveAllowed, type AddressPolicy } from "./ssrf.ts";

export const DEFAULT_USER_AGENT = "SourcingBot/1.0 (+supplier research)";
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Web ports only: a crawled link or redirect must not reach SSH, SMTP, databases or admin panels. */
export const DEFAULT_ALLOWED_PORTS: readonly number[] = [80, 443, 8080, 8443];
/** Callers may add headers, but never credentials or a forged Host. */
const FORBIDDEN_HEADERS = new Set(["host", "authorization", "proxy-authorization", "cookie"]);

export interface FetcherOptions {
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly userAgent?: string;
  /** Which resolved addresses may be contacted; defaults to public and not this machine. */
  readonly allowAddress?: AddressPolicy;
  readonly allowedPorts?: readonly number[];
  /** Send every request through this proxy (HĐ 6.4: an approved one only). */
  readonly proxy?: ProxyEndpoint;
}

export interface FetchRequest {
  readonly method?: "GET" | "HEAD";
  readonly headers?: Readonly<Record<string, string>>;
  /** false: return the first 3xx as is (status + `location` header) instead of following it. */
  readonly followRedirects?: boolean;
}

export interface FetchedPage {
  readonly url: string;
  readonly finalUrl: string;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly contentType: string | null;
  /** Decompressed body; empty for HEAD. */
  readonly body: Uint8Array;
  readonly redirects: readonly string[];
}

export type FetchErrorCode =
  | "BAD_URL"
  | "BLOCKED_DESTINATION"
  | "TOO_MANY_REDIRECTS"
  | "BODY_TOO_LARGE"
  | "TIMEOUT"
  | "DNS"
  | "DNS_TEMPORARY"
  | "TLS"
  | "NETWORK";

export class FetchError extends Error {
  constructor(
    readonly code: FetchErrorCode,
    message: string,
    readonly url: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "FetchError";
  }
}

const TLS_CODES = /^(CERT_|ERR_TLS|ERR_SSL|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|HOSTNAME_MISMATCH)/;

function errorCodes(error: unknown): string[] {
  const codes: string[] = [];
  for (let e: unknown = error, depth = 0; e && depth < 6; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") codes.push(code);
    if ((e as Error).name === "TimeoutError" || (e as Error).name === "AbortError") codes.push("TIMEOUT");
  }
  return codes;
}

function toFetchError(error: unknown, url: string): FetchError {
  if (error instanceof FetchError) return error;
  const codes = errorCodes(error);
  const message = (error as Error)?.message ?? String(error);
  const has = (predicate: (code: string) => boolean) => codes.some(predicate);
  if (has((c) => c === "BLOCKED_DESTINATION")) return new FetchError("BLOCKED_DESTINATION", message, url, { cause: error });
  if (has((c) => c === "TIMEOUT" || c.includes("TIMEOUT"))) return new FetchError("TIMEOUT", message, url, { cause: error });
  if (has((c) => c === "ENOTFOUND" || c === "ENODATA")) return new FetchError("DNS", message, url, { cause: error });
  if (has((c) => c === "EAI_AGAIN")) return new FetchError("DNS_TEMPORARY", message, url, { cause: error });
  if (has((c) => TLS_CODES.test(c))) return new FetchError("TLS", message, url, { cause: error });
  return new FetchError("NETWORK", message, url, { cause: error });
}

function portOf(url: URL): number {
  return url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
}

function callerHeaders(headers: Readonly<Record<string, string>> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !FORBIDDEN_HEADERS.has(name.toLowerCase())));
}

function parseUrl(raw: string, base?: string): URL {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch (error) {
    throw new FetchError("BAD_URL", `Invalid URL: ${raw}`, raw, { cause: error });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new FetchError("BAD_URL", `Unsupported scheme: ${url.protocol}`, raw);
  if (url.username || url.password) throw new FetchError("BAD_URL", "Credentials in URL are not allowed", raw);
  return url;
}

function flatHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).flatMap(([name, value]) => (value === undefined ? [] : [[name, Array.isArray(value) ? value.join(", ") : value]])),
  );
}

function decompress(body: Buffer, encoding: string | undefined, maxBytes: number, url: string): Buffer {
  const options = { maxOutputLength: maxBytes };
  try {
    switch (encoding?.trim().toLowerCase()) {
      case "gzip":
      case "x-gzip":
        return gunzipSync(body, options);
      case "br":
        return brotliDecompressSync(body, options);
      case "deflate":
        return inflateSync(body, options);
      default:
        return body;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
      throw new FetchError("BODY_TOO_LARGE", `Decompressed body exceeds ${maxBytes} bytes`, url, { cause: error });
    }
    throw new FetchError("NETWORK", `Cannot decode ${encoding} body`, url, { cause: error });
  }
}

export interface Fetcher {
  fetch(url: string, request?: FetchRequest): Promise<FetchedPage>;
  close(): Promise<void>;
}

export function createFetcher(options: FetcherOptions = {}): Fetcher {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxBytes = options.maxBytes ?? 8 * 1024 * 1024;
  const maxRedirects = options.maxRedirects ?? 5;
  const allow = options.allowAddress ?? crawlerAddressPolicy();
  const ports = new Set(options.allowedPorts ?? DEFAULT_ALLOWED_PORTS);
  const connectTimeout = Math.min(timeoutMs, 10_000);
  // Through a proxy the target is resolved there, so each hop is checked with resolveAllowed below.
  const agent: Dispatcher = options.proxy
    ? proxyDispatcher(options.proxy, connectTimeout)
    : new Agent({ connect: { lookup: guardedLookup(allow), timeout: connectTimeout }, connections: 64 });
  const baseHeaders = {
    "user-agent": options.userAgent ?? DEFAULT_USER_AGENT,
    accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "accept-language": "zh-CN,zh;q=0.9,en;q=0.5",
    "accept-encoding": "gzip, deflate, br",
  };

  async function readBody(body: AsyncIterable<Buffer> & { destroy(): void }, declared: number, url: string): Promise<Buffer> {
    if (declared > maxBytes) {
      body.destroy();
      throw new FetchError("BODY_TOO_LARGE", `Body of ${declared} bytes exceeds ${maxBytes}`, url);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of body) {
      size += chunk.length;
      if (size > maxBytes) {
        body.destroy();
        throw new FetchError("BODY_TOO_LARGE", `Body exceeds ${maxBytes} bytes`, url);
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function fetchPage(rawUrl: string, req: FetchRequest = {}): Promise<FetchedPage> {
    const signal = AbortSignal.timeout(timeoutMs);
    const redirects: string[] = [];
    let method = req.method ?? "GET";
    let url = parseUrl(rawUrl);
    const origin = url.origin;
    let extraHeaders = callerHeaders(req.headers);
    try {
      for (;;) {
        if (!ports.has(portOf(url))) throw new FetchError("BLOCKED_DESTINATION", `Port ${portOf(url)} is not allowed`, url.href);
        // IP literals never reach the lookup hook, so check them here as well.
        await resolveAllowed(url.hostname, allow);
        const response = await request(url, {
          dispatcher: agent,
          method,
          headers: { ...baseHeaders, ...extraHeaders },
          signal,
          headersTimeout: timeoutMs,
          bodyTimeout: timeoutMs,
        });
        const headers = flatHeaders(response.headers);
        const location = headers.location;
        if (REDIRECT_STATUSES.has(response.statusCode) && location && req.followRedirects !== false) {
          await response.body.dump();
          if (redirects.length >= maxRedirects) throw new FetchError("TOO_MANY_REDIRECTS", `More than ${maxRedirects} redirects`, rawUrl);
          url = parseUrl(location, url.href);
          redirects.push(url.href);
          // Caller headers belong to the origin they were meant for.
          if (url.origin !== origin) extraHeaders = {};
          if (response.statusCode === 303) method = "GET";
          continue;
        }
        const raw = method === "HEAD" ? Buffer.alloc(0) : await readBody(response.body, Number(headers["content-length"] ?? 0), url.href);
        return {
          url: rawUrl,
          finalUrl: url.href,
          status: response.statusCode,
          headers,
          contentType: headers["content-type"] ?? null,
          body: decompress(raw, headers["content-encoding"], maxBytes, url.href),
          redirects,
        };
      }
    } catch (error) {
      if (error instanceof BlockedDestinationError) throw new FetchError("BLOCKED_DESTINATION", error.message, url.href, { cause: error });
      throw toFetchError(error, url.href);
    }
  }

  return { fetch: fetchPage, close: () => agent.close() };
}
