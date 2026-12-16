/**
 * 百度爱采购 (b2b.baidu.com) shop pages, ported from crawl-lab baidu_b2b.py. Search finds them through
 * a SERP `site:` filter; a shop is identified by `/shop/<id>` and its profile facts (address, legal
 * representative, registered capital) are embedded as JSON in the page, not rendered as text.
 */
const HOST = "b2b.baidu.com";
const SHOP_PATH = /^\/shop\/([0-9A-Za-z_-]{4,40})(?:\/|$)/;
const JUMP_PATH = "/b2bsearch/jump";
const TITLE_SUFFIX = /\s*[-–—|]\s*百度爱采购\s*$/u;
const MAX_VALUE_CHARS = 200;
/** Embedded JSON keys → claim fields; the first non-empty value of each key is taken. */
const EMBEDDED: Readonly<Record<string, string>> = { address: "address", legalPerson: "legal_representative", regCapital: "registered_capital" };

export interface B2bClaim {
  readonly field: string;
  readonly rawValue: string;
  readonly quote: string;
  readonly attrs: Readonly<Record<string, unknown>>;
}

function shopIdOf(url: URL): string | null {
  if (url.protocol !== "https:" || url.hostname !== HOST || url.port) return null;
  return SHOP_PATH.exec(url.pathname)?.[1] ?? null;
}

/** The shop's id for a shop URL, or for a b2b redirect (`/b2bsearch/jump?url=`) to one. */
export function b2bShopId(raw: string): string | null {
  const url = URL.parse(raw);
  if (!url) return null;
  if (url.hostname === HOST && url.pathname === JUMP_PATH) {
    const target = url.searchParams.get("url");
    return target && target !== raw ? b2bShopId(target) : null;
  }
  return shopIdOf(url);
}

/** Canonical `https://b2b.baidu.com/shop/<id>` (tabs, query strings and redirects removed). */
export function b2bShopUrl(raw: string): string | null {
  const id = b2bShopId(raw);
  return id ? `https://${HOST}/shop/${id}` : null;
}

/** Mention key: one supplier origin per shop (all shops share the baidu.com domain). */
export function b2bShopGroup(id: string): string {
  return `dir:b2b.baidu:${id}`;
}

function embeddedValue(html: string, key: string): { value: string; raw: string } | null {
  const pattern = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.){1,${MAX_VALUE_CHARS * 6}})"`, "gu");
  for (const match of html.matchAll(pattern)) {
    let value: string;
    try {
      value = (JSON.parse(`"${match[1]}"`) as string).trim();
    } catch {
      continue;
    }
    if (value) return { value: value.slice(0, MAX_VALUE_CHARS), raw: match[0].slice(0, MAX_VALUE_CHARS) };
  }
  return null;
}

/** Company name from the shop title and the profile facts embedded in a shop page. */
export function b2bShopClaims(url: string, html: string, title: string | null): B2bClaim[] {
  if (!b2bShopId(url)) return [];
  const claims: B2bClaim[] = [];
  const name = title?.replace(TITLE_SUFFIX, "").trim();
  if (title && name && name !== title.trim()) claims.push({ field: "company_name", rawValue: name, quote: title, attrs: { from: "b2b_title" } });
  for (const [key, field] of Object.entries(EMBEDDED)) {
    const found = embeddedValue(html, key);
    if (found) claims.push({ field, rawValue: found.value, quote: found.raw, attrs: { from: "b2b_profile_json" } });
  }
  return claims;
}
