/**
 * Keyword wave W0 (SAD 05 §5.1): user extras, then template expansions, then filtered LLM variants,
 * normalised, de-duplicated and capped. The result is frozen per run ("agreed keyword set", HĐ 4.5).
 */
import { createHash } from "node:crypto";

import { contextNames, directNames, queryBrandName, searchNames } from "./brand-terms.ts";
import { isWholeQuery } from "./run-keywords.ts";
import type { Brand, City, KeywordsConfig, RunTargets } from "./config.ts";
import type { RelevanceTerms } from "./relevance.ts";
import { preservesProduct, chineseProductTerms } from "./supplier-review.ts";
import { isRegionCode, requireTargetCity, targetCity } from "./target-city.ts";

export type QueryOrigin = "template" | "llm" | "extra" | "pack";

export interface PlannedQuery {
  readonly source: string;
  readonly text: string;
  readonly origin: QueryOrigin;
}

const PLACEHOLDER = /\{(brand_cn|product_alias|type_term|city_cn)\}/g;

export function normalizeQuery(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

export function querySha256(text: string): string {
  return createHash("sha256").update(normalizeQuery(text).toLowerCase(), "utf8").digest("hex");
}

interface Vocabulary {
  readonly brands: readonly Brand[];
  readonly city: City;
  readonly typeTerms: readonly string[];
}

function vocabulary(cfg: KeywordsConfig, targets: RunTargets): Vocabulary {
  const city = requireTargetCity(cfg, targets.cityKey);
  const brands = targets.brandKeys.map((key) => {
    const brand = cfg.brands[key];
    if (!brand) throw new Error(`Unknown brand key: ${key}`);
    return brand;
  });
  const typeTerms = [...new Set(targets.supplierTypes.flatMap((type) => cfg.supplier_types[type]?.terms ?? []))];
  return { brands, city, typeTerms };
}

/** All expansions of one template; consecutive items alternate brands so a cap keeps every brand. */
function expand(template: string, vocab: Vocabulary): string[] {
  const used = new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1]));
  const terms = used.has("type_term") ? vocab.typeTerms : [""];
  const out: string[] = [];
  const perBrand = vocab.brands.map((brand) => (used.has("product_alias") ? brand.product_aliases : [""]));
  const longest = Math.max(1, ...perBrand.map((aliases) => aliases.length));
  for (const term of terms) {
    for (let i = 0; i < longest; i++) {
      vocab.brands.forEach((brand, b) => {
        const alias = perBrand[b]![i];
        if (alias === undefined) return;
        out.push(
          template.replace(PLACEHOLDER, (_, name: string) =>
            name === "brand_cn" ? queryBrandName(brand) : name === "product_alias" ? alias : name === "type_term" ? term : vocab.city.name_cn,
          ),
        );
      });
    }
  }
  return out;
}

/** Round-robin over templates, so the cap keeps every template's best expansions. */
function interleave<T>(lists: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  for (let i = 0; lists.some((list) => i < list.length); i++) {
    for (const list of lists) if (i < list.length) out.push(list[i]!);
  }
  return out;
}

function mentionsAny(text: string, words: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return words.some((word) => word && lower.includes(word.toLowerCase()));
}

const MAX_VARIANT_CHARS = 60;
/** URLs, markup, line breaks and search operators never belong in a generated query. */
const NOT_A_QUERY = /https?:|www\.|[<>\n\r"“”]|\b(?:site|inurl|intitle|filetype):|(?:^|\s)-\S|\bOR\b/iu;

/** LLM variants must be a plain query naming a brand/product AND a city/type word (SAD 05 §5.1). */
export function acceptVariant(text: string, cfg: KeywordsConfig, targets: RunTargets): boolean {
  if (text.length > MAX_VARIANT_CHARS || NOT_A_QUERY.test(text)) return false;
  const vocab = vocabulary(cfg, targets);
  const rules = cfg.llm_variants;
  const words = {
    brand: vocab.brands.flatMap(searchNames),
    product_alias: vocab.brands.flatMap((b) => b.product_aliases),
    city: [vocab.city.name_cn, ...vocab.city.aliases],
    type_term: vocab.typeTerms,
  };
  return rules.must_contain_any.some((k) => mentionsAny(text, words[k])) && rules.and_any.some((k) => mentionsAny(text, words[k]));
}

function capped(candidates: readonly { text: string; origin: QueryOrigin }[], max: number) {
  const seen = new Set<string>();
  const out: { text: string; origin: QueryOrigin }[] = [];
  for (const candidate of candidates) {
    const text = normalizeQuery(candidate.text);
    const key = querySha256(text);
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push({ text, origin: candidate.origin });
    if (out.length >= max) break;
  }
  return out;
}

/** Region codes of a pack's cities (configured cities only): a run on a district of Guangzhou gets the Guangzhou pack. */
export function packRegionCodes(cfg: KeywordsConfig, cities: readonly string[]): string[] {
  return cities.flatMap((key) => (cfg.cities[key] ? targetCity(cfg, key)?.region_code ?? [] : []));
}

function packFitsCity(cfg: KeywordsConfig, cities: readonly string[], cityKey: string): boolean {
  if (cities.length === 0 || cities.includes(cityKey)) return true;
  return isRegionCode(cityKey) && packRegionCodes(cfg, cities).some((code) => cityKey.startsWith(code));
}

/** Packs that apply to the run's city, best priority first; `chosen` = the run's own choice (else the defaults). */
export function runQueryPacks(cfg: KeywordsConfig, cityKey: string, chosen?: readonly string[]): string[] {
  return Object.entries(cfg.query_packs)
    .filter(([key, pack]) => packFitsCity(cfg, pack.cities, cityKey) && (chosen ? chosen.includes(key) : pack.default))
    .sort(([a, x], [b, y]) => x.priority - y.priority || (a < b ? -1 : a > b ? 1 : 0))
    .map(([key]) => key);
}

/** Pack queries: by pack priority, packs of equal priority interleaved so a cap keeps each of them. */
function packQueries(cfg: KeywordsConfig, packs: readonly string[]): { text: string; origin: "pack" }[] {
  const byPriority = new Map<number, string[][]>();
  for (const key of packs) {
    const pack = cfg.query_packs[key];
    if (!pack) continue;
    byPriority.set(pack.priority, [...(byPriority.get(pack.priority) ?? []), pack.queries]);
  }
  return [...byPriority].sort(([a], [b]) => a - b).flatMap(([, lists]) => interleave(lists)).map((text) => ({ text, origin: "pack" }));
}

export interface KeywordWaveInput {
  readonly keywords: KeywordsConfig;
  readonly targets: RunTargets;
  /** Sources enabled for the run, e.g. `baidu`, `bing_cn`, `alibaba1688`. */
  readonly sources: readonly string[];
  readonly extraKeywords?: readonly string[];
  readonly llmVariants?: readonly string[];
  readonly maxQueriesPerSource?: number;
  readonly unlimitedSerpQueries?: boolean;
  readonly interleaveSources?: boolean;
  /** Query packs to run (keys of `query_packs`, already filtered by `runQueryPacks`). */
  readonly queryPacks?: readonly string[];
}

/** Search engines take the packs; 1688 and other browser sources keep brand queries only. */
const PACK_SOURCES: ReadonlySet<string> = new Set(["baidu", "bing_cn", "baidu_b2b"]);

export function planQueries(input: KeywordWaveInput): PlannedQuery[] {
  const { keywords, targets } = input;
  const vocab = vocabulary(keywords, targets);
  const extras = (input.extraKeywords ?? []).map((text) => ({ text, origin: "extra" as const }));
  const variants = (input.llmVariants ?? [])
    .filter((text) => acceptVariant(text, keywords, targets) && preservesProduct(text, input.extraKeywords ?? []))
    .slice(0, keywords.llm_variants.max)
    .map((text) => ({ text, origin: "llm" as const }));
  const packs = packQueries(keywords, input.queryPacks ?? []);
  const fromTemplates = (templates: readonly string[]) =>
    interleave(templates.map((t) => expand(t, vocab))).map((text) => ({ text, origin: "template" as const }));

  const bySource = input.sources.map((source) => {
    const override = keywords.source_overrides[source];
    const own = override && override.templates.length > 0;
    const products = chineseProductTerms(input.extraKeywords ?? []);
    const focused = products.flatMap(product => vocab.typeTerms.flatMap(type => vocab.brands.map(brand => ({
      text: [queryBrandName(brand), product, type, source === "alibaba1688" ? "" : vocab.city.name_cn].filter(Boolean).join(" "), origin: "template" as const,
    }))));
    const templates = fromTemplates(own ? override.templates : keywords.templates)
      .map(q => products.length && !preservesProduct(q.text, input.extraKeywords ?? []) ? { ...q, text: `${q.text} ${products[0]}` } : q);
    // In a query the customer wrote, a short code (YSL) names the brand as well as 圣罗兰 does.
    const brandTerms = vocab.brands.flatMap((b) => [...searchNames(b), ...contextNames(b)]);
    const contextual = extras.filter(q => !isWholeQuery(q.text) && !mentionsAny(q.text, brandTerms)).flatMap(q =>
      vocab.brands.map(brand => ({ text: [queryBrandName(brand), q.text, vocab.typeTerms[0] ?? "供应商", source === "alibaba1688" ? "" : vocab.city.name_cn].filter(Boolean).join(" "), origin: "template" as const })));
    // Specific commercial queries get the scarce raw-URL slots before broad standalone words.
    const packed = PACK_SOURCES.has(source) ? packs : [];
    const candidates = products.length ? [...focused, ...variants, ...contextual, ...extras, ...packed, ...templates]
      : [...contextual, ...extras, ...packed, ...variants, ...templates];
    if (source === "alibaba1688") {
      const typed = (input.extraKeywords ?? []).filter(text => /\p{Script=Han}/u.test(text));
      const primaryProducts = [...new Set([...typed, ...products, ...(!typed.length && !products.length ? input.extraKeywords ?? [] : [])])];
      const primary = primaryProducts.length ? primaryProducts.flatMap(product => vocab.brands.map(brand => ({ text: `${brand.name_cn} ${product}`, origin: "template" as const })))
        : interleave(vocab.brands.map(brand => brand.product_aliases.map(product => ({ text: `${brand.name_cn} ${product}`, origin: "template" as const }))));
      const validVariants = variants.filter(q => mentionsAny(q.text, brandTerms));
      // One core query per brand first. Selected supplier types do not multiply the query set.
      const ordered = [...primary.slice(0, vocab.brands.length), ...validVariants, ...primary.slice(vocab.brands.length)];
      return capped(ordered.length ? ordered : candidates, input.maxQueriesPerSource ?? keywords.max_queries).map(q => ({ source, ...q }));
    }
    const unlimited = input.unlimitedSerpQueries && (source === "baidu" || source === "bing_cn");
    return capped(candidates, unlimited ? Infinity : input.maxQueriesPerSource ?? keywords.max_queries).map((q) => ({ source, ...q }));
  });
  return input.interleaveSources ? interleave(bySource) : bySource.flat();
}

/** Fingerprint of the frozen keyword set, stored on the run. */
export function keywordSetSha256(queries: readonly PlannedQuery[]): string {
  const lines = queries.map((q) => `${q.source}\t${q.text}`).sort();
  return createHash("sha256").update(lines.join("\n"), "utf8").digest("hex");
}

/** Terms for the cheap relevance gate (screenshots) of this run. */
export function relevanceTermsFor(cfg: KeywordsConfig, targets: RunTargets, origin?: string): RelevanceTerms {
  const vocab = vocabulary(cfg, targets);
  return {
    // A pack query names no brand: international-cosmetics wording stands in for it.
    targetTerms: [...vocab.brands.flatMap(directNames), ...(origin === "pack" ? cfg.pack_relevance_terms : [])],
    contextTerms: vocab.brands.flatMap(contextNames),
    typeTerms: vocab.typeTerms,
    cityTerms: [vocab.city.name_cn, ...vocab.city.aliases],
  };
}
