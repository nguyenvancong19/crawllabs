/**
 * Baidu result links (`www.baidu.com/link?url=…`) hide the target behind a redirect (SAD 05 §5.2).
 * Resolution reads Baidu's own answer only — the first `Location`, or the page's `meta refresh` /
 * `location.replace(...)` — and never follows it to the target: the target is fetched later by its own
 * job, under its own robots.txt, rate limit and circuit. A Baidu verification page is reported as
 * `blocked` so the caller backs off (HĐ 9.4: never push through anti-bot pages).
 */
import { decodeBody, type Fetcher } from "@sourcinghub/infra";

const META_TAG = /<meta\b[^>]*>/gi;
const REFRESH = /http-equiv\s*=\s*["']?refresh/i;
// Baidu writes `content="0;URL='http://…'"`: the URL may be quoted inside the attribute.
const REFRESH_URL = /url\s*=\s*['"]?([^'">\s]+)/i;
const LOCATION_REPLACE = /location\.(?:replace|href)\s*\(?\s*=?\s*["']([^"']+)["']/i;

export function isBaiduLink(url: string): boolean {
  const parsed = URL.parse(url);
  return !!parsed && /(^|\.)baidu\.com$/.test(parsed.hostname) && parsed.pathname === "/link" && parsed.searchParams.has("url");
}

function offBaidu(url: string): boolean {
  const host = URL.parse(url)?.hostname ?? "";
  return host !== "" && !/(^|\.)baidu\.com$/.test(host);
}

export type BaiduResolution =
  | { readonly kind: "target"; readonly url: string }
  | { readonly kind: "blocked" }
  | { readonly kind: "unresolved"; readonly status: number };

function absoluteOffBaidu(raw: string, base: string): string | null {
  const absolute = URL.parse(raw.replace(/&amp;/g, "&"), base)?.href ?? null;
  return absolute && offBaidu(absolute) ? absolute : null;
}

export async function resolveBaiduLink(url: string, fetcher: Fetcher): Promise<BaiduResolution> {
  const page = await fetcher.fetch(url, { followRedirects: false });
  const location = page.headers.location;
  if (page.status >= 300 && page.status < 400 && location) {
    const target = absoluteOffBaidu(location, url);
    // Redirected within Baidu (e.g. wappass.baidu.com verification): treat as an anti-bot block.
    return target ? { kind: "target", url: target } : { kind: "blocked" };
  }
  if (page.status === 403 || page.status === 429) return { kind: "blocked" };
  if (page.status !== 200) return { kind: "unresolved", status: page.status };
  const html = decodeBody(page.body, page.contentType).text;
  const refresh = html.match(META_TAG)?.find((tag) => REFRESH.test(tag));
  const raw = (refresh ? REFRESH_URL.exec(refresh)?.[1] : undefined) ?? LOCATION_REPLACE.exec(html)?.[1];
  const target = raw ? absoluteOffBaidu(raw, url) : null;
  if (target) return { kind: "target", url: target };
  return /安全验证|百度安全验证|wappass|captcha/i.test(html) ? { kind: "blocked" } : { kind: "unresolved", status: page.status };
}
