/**
 * LLM extraction output and the quote check (SAD 05 §5.3).
 *
 * Every field carries a verbatim quote. A field is kept only when `canon(quote)` occurs in
 * `canon(pageText)` and its value occurs in `canon(quote)` (phones and USCC compare digits/
 * characters only, so `+86 20 8765 4321` matches a quote reading `020-87654321`).
 */
import { z } from "zod";

import { canon } from "./normalize/text.ts";

const quoted = z.object({ value: z.string(), quote: z.string() });
const one = () => quoted.nullable().default(null);
const many = () => z.array(quoted).default([]);

export const EXTRACTION_SCHEMA_VERSION = "1";

export const extractionSchema = z.object({
  is_relevant: z.boolean(),
  company_name: one(),
  legal_name: one(),
  uscc: one(),
  phones: many(),
  wechat_ids: many(),
  emails: many(),
  address: one(),
  contact_person: one(),
  brands: many(),
  wholesale_signals: many(),
  moq: one(),
  price_info: many(),
  scale_signals: many(),
  trade_signals: many(),
  self_described_type: one(),
  founded: one(),
  authorization_claims: many(),
});

export type Extraction = z.infer<typeof extractionSchema>;
export type Quoted = z.infer<typeof quoted>;

export interface QuoteCheckResult {
  readonly extraction: Extraction;
  /** Paths of removed values, e.g. `phones[1]`, `legal_name`. */
  readonly dropped: readonly string[];
}

const digits = (text: string) => text.replace(/\D/g, "");

function valueInQuote(field: string, item: Quoted, quote: string): boolean {
  if (field === "phones") {
    // Compare national digits: drop the country code and the trunk prefix on both sides.
    const national = (text: string) => digits(text).replace(/^86/, "").replace(/^0/, "");
    const value = national(item.value);
    return value.length >= 7 && national(quote).includes(value);
  }
  if (field === "uscc") return canon(quote).toUpperCase().includes(canon(item.value).toUpperCase());
  return quote.includes(canon(item.value));
}

/** Longer values/quotes are not facts but copied page sections (and would overflow Excel cells). */
export const MAX_VALUE_CHARS = 500;
export const MAX_QUOTE_CHARS = 1_000;

function verified(field: string, item: Quoted, page: string): boolean {
  if (item.value.length > MAX_VALUE_CHARS || item.quote.length > MAX_QUOTE_CHARS) return false;
  const quote = canon(item.quote);
  return quote.length > 0 && page.includes(quote) && valueInQuote(field, item, quote);
}

export function checkQuotes(extraction: Extraction, pageText: string): QuoteCheckResult {
  const page = canon(pageText);
  const dropped: string[] = [];
  const kept: Record<string, unknown> = { is_relevant: extraction.is_relevant };
  for (const [field, value] of Object.entries(extraction)) {
    if (field === "is_relevant") continue;
    if (Array.isArray(value)) {
      kept[field] = value.filter((item, i) => verified(field, item, page) || (dropped.push(`${field}[${i}]`), false));
    } else if (value && typeof value === "object") {
      const ok = verified(field, value as Quoted, page);
      if (!ok) dropped.push(field);
      kept[field] = ok ? value : null;
    } else {
      kept[field] = value;
    }
  }
  return { extraction: kept as Extraction, dropped };
}
