/**
 * Outbound proxy for the crawler (HĐ 6.4: used only after Bên A approves it). The target is still
 * checked here against the SSRF policy before every hop; the proxy only carries the connection.
 */
import type { ProxyRecord } from "@sourcinghub/db";
import { ProxyAgent, Socks5ProxyAgent, type Dispatcher } from "undici";

import type { SecretBox } from "../crypto/secret-box.ts";
import type { Fetcher } from "./fetcher.ts";
import { resolveAllowed } from "./ssrf.ts";

export interface ProxyEndpoint {
  readonly scheme: "http" | "https" | "socks5";
  readonly host: string;
  readonly port: number;
  readonly username: string | null;
  readonly password: string | null;
}

/** Context the proxy password is sealed under (its id: a rename keeps it readable). */
export const proxySecretContext = (id: number) => `proxy:${id}`;

export function openProxy(record: ProxyRecord, box: SecretBox): ProxyEndpoint {
  return {
    scheme: record.scheme,
    host: record.host,
    port: record.port,
    username: record.username,
    password: record.sealed ? box.open(record.sealed, proxySecretContext(record.id)) : null,
  };
}

/** `http://user:***@host:port` for logs and the CLI (never the password). */
export function proxyDisplay(p: Pick<ProxyEndpoint, "scheme" | "host" | "port" | "username">): string {
  return `${p.scheme}://${p.username ? `${p.username}:***@` : ""}${p.host}:${p.port}`;
}

export function proxyDispatcher(p: ProxyEndpoint, connectTimeoutMs: number): Dispatcher {
  if (p.scheme === "socks5") {
    return new Socks5ProxyAgent(`socks5://${p.host}:${p.port}`, {
      connections: 16,
      requestTls: { timeout: connectTimeoutMs },
      ...(p.username && { username: p.username, password: p.password ?? "" }),
    });
  }
  const uri = new URL(`${p.scheme}://${p.host}:${p.port}`);
  if (p.username) {
    uri.username = encodeURIComponent(p.username);
    uri.password = encodeURIComponent(p.password ?? "");
  }
  return new ProxyAgent({ uri: uri.href, connections: 16, proxyTls: { timeout: connectTimeoutMs }, requestTls: { timeout: connectTimeoutMs } });
}

/**
 * A proxy must be a public address: one on this machine or its network would let a proxy test probe
 * internal services (databases, admin panels) from the server.
 */
export async function assertPublicProxy(p: Pick<ProxyEndpoint, "host">): Promise<void> {
  try {
    await resolveAllowed(p.host);
  } catch {
    throw new Error(`Proxy “${p.host}” không phải địa chỉ công khai (hoặc không phân giải được tên miền)`);
  }
}

/** Where the proxy exits (IP, country) and how fast; the page answering is a public IP echo. */
export const PROXY_CHECK_URL = "https://ipinfo.io/json";

export async function checkProxy(fetcher: Fetcher, now: () => number = Date.now): Promise<{ exitIp: string; country: string | null; latencyMs: number }> {
  const started = now();
  const page = await fetcher.fetch(PROXY_CHECK_URL, { headers: { accept: "application/json" } });
  const latencyMs = Math.round(now() - started);
  if (page.status !== 200) throw new Error(`HTTP ${page.status} từ ${PROXY_CHECK_URL}`);
  const body = JSON.parse(Buffer.from(page.body).toString("utf8")) as { ip?: unknown; country?: unknown };
  if (typeof body.ip !== "string") throw new Error("Không đọc được IP ra ngoài của proxy");
  return { exitIp: body.ip, country: typeof body.country === "string" ? body.country : null, latencyMs };
}

export interface ProxyLine extends ProxyEndpoint {
  readonly line: number;
}

const HOST = /^[A-Za-z0-9.-]{1,253}$/;
const SCHEMES = new Set(["http", "https", "socks5"]);

/** One proxy per line: `scheme://user:pass@host:port` or `host:port[:user:pass]` (http). Blank lines and `#` comments are skipped. */
export function parseProxyLines(text: string): { proxies: ProxyLine[]; errors: { line: number; reason: string }[] } {
  const proxies: ProxyLine[] = [];
  const errors: { line: number; reason: string }[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const value = raw.trim();
    if (!value || value.startsWith("#")) return;
    const parsed = value.includes("://") ? fromUrl(value) : fromColons(value);
    if (typeof parsed === "string") return void errors.push({ line, reason: parsed });
    if (!HOST.test(parsed.host)) return void errors.push({ line, reason: "Host không hợp lệ" });
    if (!Number.isInteger(parsed.port) || parsed.port < 1 || parsed.port > 65535) return void errors.push({ line, reason: "Cổng phải từ 1 đến 65535" });
    if (parsed.scheme === "socks5" && parsed.username) return void errors.push({ line, reason: "socks5 có tài khoản không dùng được cho trình duyệt 1688: dùng http/https" });
    proxies.push({ ...parsed, line });
  });
  return { proxies, errors };
}

function fromUrl(value: string): ProxyEndpoint | string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "Không đọc được địa chỉ proxy";
  }
  const scheme = url.protocol.replace(/:$/, "");
  if (!SCHEMES.has(scheme)) return "Chỉ nhận http, https hoặc socks5";
  return {
    scheme: scheme as ProxyEndpoint["scheme"],
    host: url.hostname,
    port: Number(url.port),
    username: url.username ? decodeURIComponent(url.username) : null,
    password: url.password ? decodeURIComponent(url.password) : null,
  };
}

function fromColons(value: string): ProxyEndpoint | string {
  const parts = value.split(":");
  if (parts.length !== 2 && parts.length !== 4) return "Dạng host:port hoặc host:port:user:pass";
  const [host = "", port = "", username, password] = parts;
  return { scheme: "http", host, port: Number(port), username: username || null, password: password || null };
}
