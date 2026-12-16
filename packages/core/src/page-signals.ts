/**
 * Deterministic page signals (no LLM): target-brand mentions, wholesale wording and a company name in
 * the title. Each becomes a `rules` claim whose quote is the verbatim text around the match, so a
 * run without an LLM can still classify suppliers and score brand mentions (SAD 05 §5.3).
 *
 * A brand named next to machines, raw materials, empty packaging or a tutorial (ported from crawl-lab
 * product_intent.py) is not a sign of selling the finished product: that sentence gives a
 * `wrong_form` claim instead of a brand mention.
 */
import { brandNameIn, mentions, productsIn } from "./brand-terms.ts";
import type { KeywordsConfig } from "./config.ts";

export type WrongForm = "equipment" | "raw_material" | "packaging" | "instruction";

export interface SignalClaim {
  readonly field: "brands" | "products" | "product_variants" | "wholesale_signals" | "company_name" | "wrong_form";
  readonly rawValue: string;
  readonly normValue: string | null;
  readonly attrs: Readonly<Record<string, unknown>>;
  readonly quote: string;
}

/** Checked per sentence that names a target brand or product (the page may sell both). */
const WRONG_FORM: readonly (readonly [WrongForm, RegExp])[] = [
  ["equipment", /灌装机|灌装设备|充填机|乳化机|均质机|口红机|唇膏机|生产设备|加工设备|包装机|生产线|流水线|filling (?:machine|line)|production line/iu],
  ["raw_material", /原材料|化妆品原料|原料供应|原料批发|色粉|颜料|云母粉|珠光粉|半成品|膏体|基料|pigments?\b|\bmica\b|raw materials?/iu],
  ["packaging", /模具|空管|空瓶|空盒|口红管|唇膏管|包装盒|包装材料|包材|瓶盖|泵头|empty (?:tubes?|bottles?|containers?)|packaging materials?/iu],
  ["instruction", /教程|配方教程|自制|如何制作|怎么做|tutorial|how to make|\bdiy\b/iu],
];
/** The same sentence says the finished product itself is sold (批发 alone does not: 空瓶批发). */
const FINISHED_GOODS = /成品|正品|现货|专柜/u;
const SENTENCE = /[;；。!?！？|｜]/u;
const QUOTE_CHARS = 200;
const MAX_LINE_CHARS = 4_000;
const WHOLESALE_TERMS = ["批发", "一件代发", "起批", "招代理", "代理加盟", "厂家直供", "货源"];
/** A Chinese company name: 2–40 characters ending with a legal form. */
const COMPANY = /[\p{Script=Han}（）()·]{2,40}?(?:股份有限公司|有限责任公司|有限公司|商行|经营部|贸易行)/u;

/** Up to 200 characters of `line` around `value`, verbatim (the quote check finds it in the page). */
function quoteAround(line: string, value: string): string {
  const at = Math.max(0, line.normalize("NFKC").toLowerCase().indexOf(value.normalize("NFKC").toLowerCase()));
  const start = Math.max(0, Math.min(at - 60, line.length - QUOTE_CHARS));
  return line.slice(start, start + QUOTE_CHARS).trim();
}

function firstLine(lines: readonly string[], names: readonly string[]): { line: string; name: string } | null {
  for (const line of lines) {
    const lower = line.normalize("NFKC").toLowerCase();
    const name = names.find((n) => n.trim() && mentions(lower, n));
    if (name) return { line, name };
  }
  return null;
}

function wrongFormOf(sentence: string): { kind: WrongForm; term: string } | null {
  if (FINISHED_GOODS.test(sentence)) return null;
  for (const [kind, pattern] of WRONG_FORM) {
    const term = pattern.exec(sentence)?.[0];
    if (term) return { kind, term };
  }
  return null;
}

export function pageSignalClaims(title: string | null, text: string, keywords: KeywordsConfig): SignalClaim[] {
  const lines = [title ?? "", ...text.split("\n")].map((l) => l.trim()).filter((l) => l.length > 0 && l.length <= MAX_LINE_CHARS);
  const sentences = lines.flatMap((line) => line.split(SENTENCE)).map((s) => s.trim()).filter(Boolean);
  const claims: SignalClaim[] = [];
  const wrongForms = new Map<WrongForm, SignalClaim>();

  for (const [key, brand] of Object.entries(keywords.brands)) {
    const clean: { line: string; name: string }[] = [];
    for (const sentence of sentences) {
      const name = brandNameIn(sentence, key, keywords);
      if (!name) continue;
      const wrong = wrongFormOf(sentence);
      if (!wrong) clean.push({ line: sentence, name });
      else if (!wrongForms.has(wrong.kind)) {
        wrongForms.set(wrong.kind, { field: "wrong_form", rawValue: wrong.term, normValue: wrong.kind, attrs: { brand: key }, quote: quoteAround(sentence, wrong.term) });
      }
    }
    const [hit] = clean;
    if (hit) claims.push({ field: "brands", rawValue: hit.name, normValue: key, attrs: { from: "page_text" }, quote: quoteAround(hit.line, hit.name) });
    const seen = new Set<string>();
    for (const { line } of clean) {
      for (const product of productsIn(line, brand)) {
        const productKey = `${key}.${product.key}`;
        if (!seen.has(productKey)) {
          seen.add(productKey);
          claims.push({ field: "products", rawValue: product.name, normValue: productKey, attrs: { from: "page_text" }, quote: quoteAround(line, product.name) });
        }
        for (const code of product.variants.filter((c) => !seen.has(`${productKey}.${c}`))) {
          seen.add(`${productKey}.${code}`);
          claims.push({ field: "product_variants", rawValue: code, normValue: `${productKey}.${code}`, attrs: { from: "page_text" }, quote: quoteAround(line, product.name) });
        }
      }
    }
  }
  claims.push(...wrongForms.values());

  const terms = [...new Set([...WHOLESALE_TERMS, ...(keywords.supplier_types.wholesaler?.terms ?? [])])];
  for (const term of terms) {
    const hit = firstLine(lines, [term]);
    if (hit) claims.push({ field: "wholesale_signals", rawValue: term, normValue: null, attrs: { from: "page_text" }, quote: quoteAround(hit.line, term) });
  }

  const company = title ? COMPANY.exec(title)?.[0] : undefined;
  if (title && company) claims.push({ field: "company_name", rawValue: company, normValue: null, attrs: { from: "title" }, quote: quoteAround(title, company) });
  return claims;
}
