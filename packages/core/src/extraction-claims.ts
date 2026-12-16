/**
 * LLM extraction → claims (SAD 05 §5.3–5.4). Field names follow the claim vocabulary used by the
 * rules and scoring (`phone`, `brands`, `wechat`…); brand mentions are mapped to brand keys
 * (`estee_lauder`) through names and aliases, so rules compare keys, not spellings.
 */
import { brandKeyIn, productsIn } from "./brand-terms.ts";
import { normalizeClaim } from "./claim-norm.ts";
import type { KeywordsConfig } from "./config.ts";
import type { Extraction, Quoted } from "./extraction.ts";
import { isPlausibleAddress } from "./normalize/address-check.ts";

export interface ExtractedClaim {
  readonly field: string;
  readonly rawValue: string;
  readonly normValue: string | null;
  readonly attrs: Readonly<Record<string, unknown>>;
  readonly quote: string;
}

const FIELD_NAMES: Readonly<Record<string, string>> = {
  phones: "phone",
  wechat_ids: "wechat",
  emails: "email",
};

/** Brand key the mention names; the quote gives a nickname its context (迪奥口红 vs 雕牌洗衣粉). */
export function brandKeyOf(value: string, keywords: KeywordsConfig, quote = ""): string | null {
  return brandKeyIn(quote ? `${value} ${quote}` : value, keywords);
}

function toClaims(field: string, item: Quoted, keywords: KeywordsConfig): ExtractedClaim[] {
  if (field === "brands") {
    const key = brandKeyOf(item.value, keywords, item.quote);
    const brand = { field, rawValue: item.value, normValue: key, attrs: key ? {} : { known_brand: false }, quote: item.quote };
    const products = key ? productsIn(`${item.value} ${item.quote}`, keywords.brands[key]!) : [];
    return [brand, ...products.flatMap((p) => [
      { field: "products", rawValue: p.name, normValue: `${key}.${p.key}`, attrs: {}, quote: item.quote },
      ...p.variants.map((code) => ({ field: "product_variants", rawValue: code, normValue: `${key}.${p.key}.${code}`, attrs: {}, quote: item.quote })),
    ])];
  }
  const normalized = normalizeClaim(field, item.value);
  return [{ field, rawValue: item.value, quote: item.quote, ...normalized }];
}

export function extractionToClaims(extraction: Extraction, keywords: KeywordsConfig): ExtractedClaim[] {
  if (!extraction.is_relevant) return [];
  return Object.entries(extraction).flatMap(([key, value]) => {
    if (key === "is_relevant" || value === null || typeof value !== "object") return [];
    const field = FIELD_NAMES[key] ?? key;
    const items = Array.isArray(value) ? value : [value as Quoted];
    return items
      .filter((item) => item.value.trim() && (field !== "address" || isPlausibleAddress(item.value)))
      .flatMap((item) => toClaims(field, item, keywords));
  });
}
