/**
 * Deterministic, label-based extraction from a page (no LLM). Ported from crawl-lab extract.py.
 *
 * Produces claims with `extracted_by="rules"`: labelled phones (incl. 400/800), USCC, company name,
 * addresses with role (office/factory/registered/contact), labelled Douyin / Xiaohongshu accounts, `tel:` links and JSON-LD
 * Organization/Product. Every quote is a verbatim fragment of the page so it passes quote checks.
 */
import { NodeType, parse, type HTMLElement, type Node } from "node-html-parser";
import { isPlausibleAddress } from "./normalize/address-check.ts";

// `\p{Nd}` and the letter/number guards keep Python's Unicode-aware `\d` / `\b` semantics.
const D = "\\p{Nd}";
const MOBILE = `1[3-9]${D}[-\\s]?${D}{4}[-\\s]?${D}{4}`;
const TOLL_FREE = `[48]00[-\\s]?${D}{3}[-\\s]?${D}{4}`;
const LANDLINE = `0${D}{2,3}[-\\s]?${D}{3,4}[-\\s]?${D}{4}`;
const NUMBER = `(?:\\+?86[-\\s]?)?(?:${MOBILE}|${TOLL_FREE}|${LANDLINE})`;
const WORD_END = "(?![\\p{L}\\p{N}_])";
// `\s*(?:[:：]\s*)?` matches the same text as `\s*[:：]?\s*` but cannot split a run of spaces two ways,
// so crawled pages with long whitespace runs stay linear.
// A label may also close a bracket: "[企业名称]菁纯…", "地址】广州…".
const SEP = "\\s*(?:[:：\\]】)）]\\s*)?";

export const PHONE_RE = new RegExp(
  `(?:电话|手机|联系电话|联系方式|热线|座机|Tel(?:ephone)?|Phone|Mobile)${SEP}(?<v>${NUMBER})`,
  "giu",
);
export const USCC_RE = new RegExp(
  `(?:统一社会信用代码|社会信用代码|信用代码|纳税人识别号|税号|USCC)${SEP}(?<v>[0-9A-HJ-NPQRTUWXY]{18})(?![0-9A-Z])`,
  "giu",
);
/** "抖音号：meiyuan888", "小红书ID: 12345678": an account the page itself names, nothing guessed. */
export const SOCIAL_RE = new RegExp(`(?<label>抖音号|抖音ID|抖音|小红书号|小红书ID|小红书)${SEP}(?<v>[A-Za-z0-9_.-]{3,30})(?![A-Za-z0-9_.-])`, "gu");
export const NAME_RE = new RegExp(`(?:公司名称|企业名称|商家名称|公司全称)${SEP}(?<v>[^\\s,，;；|｜。]{2,60})`, "gu");
const ADDRESS_RE = new RegExp(
  `(?<label>注册地址|办公地址|办公室地址|工厂地址|生产地址|公司地址|联系地址|厂址|地址)(?<sep>${SEP})(?<v>.{4,200})`,
  "u",
);
const ADDRESS_STOP = new RegExp(
  `电话|手机|传真|邮编|邮箱|Tel${WORD_END}|Phone${WORD_END}|Email${WORD_END}|Copyright|版权所有|[|｜。！？!?]|\\s[-–—]\\s`,
  "iu",
);
const VENDOR_LINE = /技术支持|网站建设|powered by|website (?:by|design)/iu;
// Python str.splitlines() boundaries (incl. the \x1c–\x1e separators).
// eslint-disable-next-line no-control-regex
const LINE_BREAKS = new RegExp("\\r\\n|[\\n\\r\\v\\f\\x1c-\\x1e\\x85\\u2028\\u2029]", "u");
const FOOTER_SELECTORS = ["footer", "[role=contentinfo]", ".footer", "#footer", ".site-footer", ".page-footer"];
const ORG_TYPES = new Set(["Organization", "LocalBusiness", "Store", "Corporation", "WholesaleStore"]);
const NOISE_TAGS = ["script", "style", "noscript", "template"];
const ADDRESS_TRIM = " :：;,，]】)）";

export type AddressRole = "office" | "factory" | "registered" | "contact";

export interface RuleClaim {
  readonly field: string;
  readonly rawValue: string;
  readonly quote: string;
  readonly attrs: Readonly<Record<string, unknown>>;
}

const ruleClaim = (field: string, rawValue: string, quote: string, attrs: Record<string, unknown> = {}): RuleClaim => ({
  field,
  rawValue,
  quote,
  attrs,
});

function addressRole(label: string): AddressRole {
  if (label.includes("办公")) return "office";
  if (["工厂", "生产", "厂址"].some((word) => label.includes(word))) return "factory";
  if (label.includes("注册")) return "registered";
  return "contact";
}

function strip(text: string, chars: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && chars.includes(text[start]!)) start++;
  while (end > start && chars.includes(text[end - 1]!)) end--;
  return text.slice(start, end);
}

/** All descendant text nodes joined by newlines (selectolax `text(separator="\n")`); iterative for deep DOMs. */
function textOf(root: Node): string {
  const parts: string[] = [];
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.nodeType === NodeType.TEXT_NODE) parts.push(node.text);
    else for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]!);
  }
  return parts.join("\n");
}

function linesOf(node: Node | null): string[] {
  if (!node) return [];
  return textOf(node)
    .split(LINE_BREAKS)
    .map((line) => line.trim())
    .filter((line) => line && !VENDOR_LINE.test(line));
}

function* fromLines(lines: readonly string[]): Generator<RuleClaim> {
  for (const line of lines) {
    for (const m of line.matchAll(PHONE_RE)) yield ruleClaim("phone", m.groups!.v!.trim(), m[0]);
    for (const m of line.matchAll(USCC_RE)) yield ruleClaim("uscc", m.groups!.v!.toUpperCase(), m[0]);
    for (const m of line.matchAll(NAME_RE)) yield ruleClaim("legal_name", m.groups!.v!, m[0]);
    for (const m of line.matchAll(SOCIAL_RE)) yield ruleClaim(m.groups!.label!.startsWith("抖音") ? "douyin" : "xiaohongshu", m.groups!.v!, m[0]);
    const address = ADDRESS_RE.exec(line);
    if (address) {
      const { label, sep, v } = address.groups as { label: string; sep: string; v: string };
      const stop = ADDRESS_STOP.exec(v);
      const value = strip(stop ? v.slice(0, stop.index) : v, ADDRESS_TRIM);
      // "地址" is often followed by a sentence, not an address: keep only plausible ones.
      if (isPlausibleAddress(value)) {
        yield ruleClaim("address", value, `${label}${sep}${value}`, { role: addressRole(label) });
      }
    }
  }
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** Every JSON object in document (pre-)order; iterative so hostile nesting cannot overflow the stack. */
function* flatten(data: unknown): Generator<Json> {
  const stack: unknown[] = [data];
  while (stack.length > 0) {
    const node = stack.pop();
    const children = Array.isArray(node) ? node : isObject(node) ? Object.values(node) : [];
    if (isObject(node)) yield node;
    for (let i = children.length - 1; i >= 0; i--) {
      if (typeof children[i] === "object" && children[i] !== null) stack.push(children[i]);
    }
  }
}

const JSON_VALUE = String.raw`("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)`;

/** The `"key": value` member exactly as written in the script, so the quote is a verbatim page fragment. */
function rawMember(raw: string, key: string, value: unknown): string | null {
  for (const m of raw.matchAll(new RegExp(`"${key}"\\s*:\\s*${JSON_VALUE}`, "g"))) {
    try {
      if (String(JSON.parse(m[1]!)) === String(value)) return m[0];
    } catch {
      continue;
    }
  }
  return null;
}

function typesOf(obj: Json): Set<string> {
  const raw = obj["@type"] ?? [];
  if (typeof raw === "string") return new Set([raw]);
  return new Set(Array.isArray(raw) ? raw.map(String) : []);
}

function* product(obj: Json, raw: string): Generator<RuleClaim> {
  const offers = obj.offers;
  const offer = Array.isArray(offers) ? offers[0] : offers;
  if (!isObject(offer)) return;
  const { price, priceCurrency = "" } = offer;
  const name = obj.name ?? "";
  const quote = price === undefined || price === null ? null : rawMember(raw, "price", price);
  if (quote) yield ruleClaim("price_info", `${String(name)}: ${String(price)} ${String(priceCurrency)}`.trim(), quote);
}

function* jsonLd(root: HTMLElement): Generator<RuleClaim> {
  for (const script of root.querySelectorAll('script[type="application/ld+json"]')) {
    const raw = script.text;
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      continue;
    }
    for (const obj of flatten(data)) {
      const kinds = typesOf(obj);
      if ([...kinds].some((kind) => ORG_TYPES.has(kind))) {
        for (const [key, field] of [["name", "company_name"], ["telephone", "phone"], ["taxID", "uscc"]] as const) {
          const value = obj[key];
          const quote = typeof value === "string" && value.trim() ? rawMember(raw, key, value) : null;
          if (quote) yield ruleClaim(field, (value as string).trim(), quote);
        }
      }
      if (kinds.has("Product")) yield* product(obj, raw);
    }
  }
}

function* telLinks(root: HTMLElement): Generator<RuleClaim> {
  for (const anchor of root.querySelectorAll('a[href^="tel:"]')) {
    const href = anchor.getAttribute("href") ?? "";
    const number = href.slice(4).replace(/[^\p{Nd}+]/gu, "");
    const digits = number.replace(/^\++/, "").length;
    if (digits >= 7 && digits <= 15) yield ruleClaim("phone", number, href);
  }
}

export function extractRuleClaims(html: string): RuleClaim[] {
  const root = parse(html);
  const claims = [...jsonLd(root), ...telLinks(root)];
  for (const node of root.querySelectorAll(NOISE_TAGS.join(", "))) node.remove();
  const footerLines: string[] = [];
  for (const footer of root.querySelectorAll(FOOTER_SELECTORS.join(", "))) {
    footerLines.push(...linesOf(footer));
    footer.remove();
  }
  claims.push(...fromLines(footerLines), ...fromLines(linesOf(root.querySelector("body") ?? root)));
  const unique = new Map<string, RuleClaim>();
  for (const claim of claims) {
    const key = JSON.stringify([claim.field, claim.rawValue]);
    if (!unique.has(key)) unique.set(key, claim);
  }
  return [...unique.values()];
}
