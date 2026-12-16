/** URL normalisation, hashing and SERP redirect decoding (SAD 05 §5.2). */
import { createHash } from "node:crypto";

import { getDomain } from "tldts";

export const DEFAULT_STRIP_PARAMS: readonly string[] = [
  "utm_*", "spm", "from", "tracelog", "bd_vid", "fbclid", "gclid", "msclkid", "ref", "_t",
];
const HTTP_SCHEMES = new Set(["http:", "https:"]);
const SAFE_PATH_CHARS = new Set("/%:@!$&'()*+,;=-._~");

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function isTracking(name: string, patterns: readonly RegExp[]): boolean {
  const lowered = name.toLowerCase();
  return patterns.some((pattern) => pattern.test(lowered));
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function encodePath(path: string): string {
  let out = "";
  for (const char of safeDecode(path)) {
    if (/^[A-Za-z0-9]$/.test(char) || SAFE_PATH_CHARS.has(char)) {
      out += char;
    } else {
      out += Array.from(new TextEncoder().encode(char), (b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`).join("");
    }
  }
  return out;
}

function normalizePath(path: string): string {
  let encoded = encodePath(path);
  if (encoded.length > 1) encoded = encoded.replace(/\/+$/, "");
  return encoded || "/";
}

function compareTuple(a: [string, string], b: [string, string]): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  if (a[1] === b[1]) return 0;
  return a[1] < b[1] ? -1 : 1;
}

/**
 * Canonical form used for `url_sha256`.
 * Throws for anything that is not a plain http(s) URL without credentials.
 */
export function normalizeUrl(raw: string, stripParams: readonly string[] = DEFAULT_STRIP_PARAMS): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`Unsupported URL: ${JSON.stringify(raw)}`);
  }
  if (!HTTP_SCHEMES.has(url.protocol) || !url.hostname) throw new Error(`Unsupported URL: ${JSON.stringify(raw)}`);
  if (url.username || url.password) throw new Error(`URL with credentials is not allowed: ${JSON.stringify(raw)}`);
  const host = url.hostname.replace(/^\.+|\.+$/g, "").toLowerCase().replace(/^www\./, "");
  const netloc = url.port ? `${host}:${url.port}` : host;
  const patterns = stripParams.map(globToRegExp);
  const query = [...new URLSearchParams(url.search).entries()]
    .filter(([key]) => !isTracking(key, patterns))
    .sort(compareTuple);
  const search = new URLSearchParams(query).toString();
  return `${url.protocol}//${netloc}${normalizePath(url.pathname)}${search ? `?${search}` : ""}`;
}

export function urlSha256(normalizedUrl: string): string {
  return createHash("sha256").update(normalizedUrl, "utf8").digest("hex");
}

/** Decode `bing.com/ck/a?...&u=a1<base64url>` click-tracking links to the target http(s) URL. */
export function decodeBingCk(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname;
  if ((host !== "bing.com" && !host.endsWith(".bing.com")) || url.pathname !== "/ck/a") return null;
  const token = url.searchParams.get("u") ?? "";
  if (!token.startsWith("a1")) return null;
  const payload = token.slice(2);
  if (!/^[A-Za-z0-9_-]*$/.test(payload)) return null;
  const target = Buffer.from(payload, "base64url").toString("utf8");
  try {
    return HTTP_SCHEMES.has(new URL(target).protocol) ? target : null;
  } catch {
    return null;
  }
}

export function registrableDomain(host: string): string | null {
  return getDomain(host.toLowerCase(), { allowPrivateDomains: false });
}
