/**
 * Brand vocabulary by role. Official names and distinctive product names both search and recognise a
 * brand. Nicknames that also mean something else (雕牌 is a detergent, 铅笔 a pencil, 小辣椒 a phone)
 * and short Latin codes (MAC, YSL, CT, EL) only recognise it, next to cosmetics wording, and never
 * become queries. A nickname two brands share (五花肉, 粉水) needs the brand's own name to count.
 */
import type { Brand, KeywordsConfig } from "./config.ts";

/** Latin names match whole words only, so the alias `EL` does not match "Elizabeth Arden". `text` is NFKC + lower-cased. */
export function mentions(text: string, name: string): boolean {
  return mentionAt(text, name) !== null;
}

function canonical(name: string): string {
  return name.normalize("NFKC").toLowerCase().trim();
}

/** Index of the first mention of `name` in `text` (NFKC + lower-cased), or null. */
function mentionAt(text: string, name: string): { index: number; length: number } | null {
  const needle = canonical(name);
  if (!needle) return null;
  if (!/[a-z0-9]/.test(needle)) {
    const index = text.indexOf(needle);
    return index < 0 ? null : { index, length: needle.length };
  }
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "u").exec(text);
  return match ? { index: match.index, length: needle.length } : null;
}

/** Latin or digits only, at most four of them: MAC, NARS, YSL, CT, EL, CPB, B5, 724. */
export function isAmbiguousLatin(term: string): boolean {
  const name = term.normalize("NFKC");
  if (/[^\x20-\x7E]/u.test(name)) return false;
  const significant = name.replace(/[^a-z0-9]/giu, "").length;
  return significant > 0 && significant <= 4;
}

const unique = (names: readonly string[]): string[] => [...new Set(names.filter((name) => name.trim()))];

/** Names that may appear in a search query. */
export function searchNames(brand: Brand): string[] {
  return unique([brand.name_cn, brand.name_en, ...brand.aliases].filter((name) => !isAmbiguousLatin(name)));
}

/** Names that recognise the brand on their own: search names and its product names. */
export function directNames(brand: Brand): string[] {
  const products = Object.values(brand.products).flatMap((p) => [p.official_name, ...p.common_names]);
  return unique([...searchNames(brand), ...brand.product_aliases, ...products]);
}

/** Names that recognise the brand only next to cosmetics wording. */
export function contextNames(brand: Brand): string[] {
  return unique([...brand.context_aliases, ...[brand.name_en, ...brand.aliases].filter(isAmbiguousLatin)]);
}

/**
 * Cosmetics wording that makes a nickname mean the brand. Trade words (批发, 代理, 正品) are left out:
 * 铅笔批发 and 雕牌洗衣粉批发 are stationery and detergent.
 */
export const COSMETICS_CONTEXT =
  /化妆品|护肤|彩妆|美妆|口红|唇釉|唇膏|唇部|眼霜|精华|粉底|面霜|面膜|乳液|爽肤水|水乳|卸妆|腮红|高光|眼影|香水|洗发|护发|发膜|身体乳|cosmetics|makeup|skincare|lipstick/iu;
/** How far from a nickname (characters, either side) cosmetics wording may be. */
export const CONTEXT_WINDOW = 60;

const sharedContext = new WeakMap<KeywordsConfig, ReadonlySet<string>>();

/** Context names listed by more than one brand of the config. */
function sharedContextNames(keywords: KeywordsConfig): ReadonlySet<string> {
  const cached = sharedContext.get(keywords);
  if (cached) return cached;
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const brand of Object.values(keywords.brands)) {
    for (const name of contextNames(brand).map(canonical)) (seen.has(name) ? shared : seen).add(name);
  }
  sharedContext.set(keywords, shared);
  return shared;
}

/** Whether `text` uses one of `names` next to cosmetics wording (MAC口红 yes, MAC笔记本 no). */
export function mentionsInContext(text: string, names: readonly string[]): boolean {
  const lower = text.normalize("NFKC").toLowerCase();
  return names.some((name) => {
    const at = mentionAt(lower, name);
    return at !== null && COSMETICS_CONTEXT.test(lower.slice(Math.max(0, at.index - CONTEXT_WINDOW), at.index + at.length + CONTEXT_WINDOW));
  });
}

/** The first name of brand `key` that `text` uses to mean it, or null. */
export function brandNameIn(text: string, key: string, keywords: KeywordsConfig): string | null {
  const brand = keywords.brands[key];
  if (!brand) return null;
  const lower = text.normalize("NFKC").toLowerCase();
  const direct = directNames(brand).find((name) => mentionAt(lower, name));
  if (direct) return direct;
  const shared = sharedContextNames(keywords);
  return contextNames(brand).find((name) => !shared.has(canonical(name)) && mentionsInContext(lower, [name])) ?? null;
}

/** Key of the first configured brand `text` names, or null. */
export function brandKeyIn(text: string, keywords: KeywordsConfig): string | null {
  return Object.keys(keywords.brands).find((key) => brandNameIn(text, key, keywords)) ?? null;
}

export interface ProductMention {
  readonly key: string;
  /** The name the text used. */
  readonly name: string;
  /** Codes of the asked-for shades/sizes the text names (5B, 50ml). */
  readonly variants: readonly string[];
}

/** `text` with every mention of `names` blanked (same length, so indexes still line up). */
function blank(text: string, names: readonly string[]): string {
  let rest = text;
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    for (let at = mentionAt(rest, name); at; at = mentionAt(rest, name)) rest = rest.slice(0, at.index) + " ".repeat(at.length) + rest.slice(at.index + at.length);
  }
  return rest;
}

/** The brand's focus products named in `text`, each with the name used and the shades/sizes named. */
export function productsIn(text: string, brand: Brand): ProductMention[] {
  const products = Object.entries(brand.products);
  // Other lines first: "YSL Loveshine Lip Oil Stick" or "Candy Glaze" must not read as Candy Glow.
  const lower = blank(text.normalize("NFKC").toLowerCase(), products.flatMap(([, p]) => p.exclude_names));
  const names = products
    .flatMap(([key, product]) => [product.official_name, ...product.common_names].map((name) => ({ key, name })))
    .sort((a, b) => b.name.length - a.name.length);
  let rest = lower;
  const found = new Map<string, string>();
  // Longest first, blanking each match: 小棕瓶眼霜 is the eye gel, not also the serum 小棕瓶.
  for (const { key, name } of names) {
    for (let at = mentionAt(rest, name); at; at = mentionAt(rest, name)) {
      if (!found.has(key)) found.set(key, name);
      rest = rest.slice(0, at.index) + " ".repeat(at.length) + rest.slice(at.index + at.length);
    }
  }
  return [...found].map(([key, name]) => {
    const variants = Object.entries(brand.products[key]!.variants)
      .filter(([code, label]) => mentionAt(lower, code) || (label !== code && mentionAt(lower, label)))
      .map(([code]) => code);
    return { key, name, variants };
  });
}

/** The brand as written in queries: a Latin-only name gets a Chinese category word (Hourglass 彩妆). */
export function queryBrandName(brand: Brand): string {
  return brand.latin_name_only ? `${brand.name_cn} 彩妆` : brand.name_cn;
}

/** Names that recognise two brands on their own: the second brand could never be told apart. */
export function brandTermConflicts(cfg: KeywordsConfig): { term: string; brands: string[] }[] {
  const owners = new Map<string, Set<string>>();
  for (const [key, brand] of Object.entries(cfg.brands)) {
    for (const name of directNames(brand).map(canonical)) owners.set(name, (owners.get(name) ?? new Set()).add(key));
  }
  return [...owners].filter(([, keys]) => keys.size > 1).map(([term, keys]) => ({ term, brands: [...keys] }));
}
