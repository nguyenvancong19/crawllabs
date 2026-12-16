/**
 * Cheap, auditable relevance heuristic (SAD 05 §5.2 screenshot gate). Ported from crawl-lab relevance.py.
 *
 * A page is relevant only when it names a target brand/product. Generic words (OEM, factory, 批发…)
 * alone never count. A target mention right after a negation (不销售…) or right before an accessory
 * word (…刷, …包装) is ignored. Type and city words then raise the score.
 */
import { mentionsInContext } from "./brand-terms.ts";
import { toSimplified } from "./normalize/text.ts";

export const DEFAULT_NEGATIONS: readonly string[] = ["不生产", "不销售", "不经营", "不做", "does not sell", "do not sell"];
export const DEFAULT_ACCESSORIES: readonly string[] = ["刷", "包装", "收纳", "空管", "模具", "色", "brush", "holder", "packaging"];
export const NEGATION_WINDOW = 12;
const TARGET_WEIGHT = 0.6;
const TYPE_WEIGHT = 0.2;
const CITY_WEIGHT = 0.2;

export interface RelevanceTerms {
  readonly targetTerms: readonly string[];
  readonly typeTerms: readonly string[];
  readonly cityTerms: readonly string[];
  /** Nicknames and short Latin codes (MAC, YSL, 雕牌): a brand mention only next to cosmetics wording. */
  readonly contextTerms?: readonly string[];
  readonly negations?: readonly string[];
  readonly accessories?: readonly string[];
}

function normalize(text: string): string {
  return toSimplified(text.normalize("NFKC")).toLowerCase().replace(/\s+/gu, " ").trim();
}

function pattern(term: string): RegExp {
  // Escape only syntax characters: `\-` is an invalid escape outside a class in unicode mode.
  let escaped = normalize(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (/[a-z0-9]/.test(escaped)) escaped = `(?<![a-z0-9])${escaped}(?![a-z0-9])`;
  return new RegExp(escaped, "gu");
}

function cleanHit(text: string, start: number, end: number, terms: RelevanceTerms): boolean {
  const before = text.slice(Math.max(0, start - NEGATION_WINDOW), start);
  if ((terms.negations ?? DEFAULT_NEGATIONS).some((n) => before.includes(normalize(n)))) return false;
  const after = text.slice(end).trimStart();
  return !(terms.accessories ?? DEFAULT_ACCESSORIES).some((a) => after.startsWith(normalize(a)));
}

function mentions(text: string, candidates: readonly string[], terms: RelevanceTerms, guarded: boolean): boolean {
  for (const term of candidates.filter((t) => normalize(t))) {
    for (const m of text.matchAll(pattern(term))) {
      if (!guarded || cleanHit(text, m.index, m.index + m[0].length, terms)) return true;
    }
  }
  return false;
}

export function relevance(text: string, terms: RelevanceTerms): number {
  const normalized = normalize(text);
  const named = mentions(normalized, terms.targetTerms, terms, true) || mentionsInContext(normalized, terms.contextTerms ?? []);
  if (!normalized || !named) return 0;
  let score = TARGET_WEIGHT;
  if (mentions(normalized, terms.typeTerms, terms, false)) score += TYPE_WEIGHT;
  if (mentions(normalized, terms.cityTerms, terms, false)) score += CITY_WEIGHT;
  return Math.round(score * 1e4) / 1e4;
}
