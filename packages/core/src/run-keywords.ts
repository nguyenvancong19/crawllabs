import { productKeywords } from "./product-keywords.ts";
import type { Brand, KeywordsConfig } from "./config.ts";

const HAN = /\p{Script=Han}/u;

/** Split explicit bilingual labels, e.g. 橘朵 (Judydoll), without guessing brand translations. */
function brandNames(label: string) {
  const text = label.normalize("NFKC").trim();
  const match = /^([^()]+?)\s*\(([^()]+)\)$/.exec(text);
  if (match) {
    const outside = match[1]!.trim(), inside = match[2]!.trim();
    const chineseOutside = HAN.test(outside), chineseInside = HAN.test(inside);
    if (chineseOutside !== chineseInside) return {
      name_cn: chineseOutside ? outside : inside, name_en: chineseOutside ? inside : outside,
      aliases: [...new Set([label, outside, inside])],
    };
  }
  return { name_cn: label, name_en: label, aliases: [label] };
}

const canonical = (value: string) => value.normalize("NFKC").trim().toLowerCase();

/** The configured brand a run's brand key or free-form label refers to, if exactly one. */
function knownBrand(base: KeywordsConfig, key: string): Brand | undefined {
  const names = brandNames(key);
  const matches = Object.values(base.brands).filter(brand => [brand.name_cn, brand.name_en, ...brand.aliases, ...brand.context_aliases].some(alias => names.aliases.some(name => canonical(alias) === canonical(name))));
  return base.brands[key] ?? (matches.length === 1 ? matches[0] : undefined);
}

/** The configured key a brand label stands for (迪奥 → dior), or the label itself. */
export function canonicalBrandKey(base: KeywordsConfig, label: string): string {
  if (base.brands[label]) return label;
  const known = knownBrand(base, label);
  return (known && Object.keys(base.brands).find((key) => base.brands[key] === known)) || label;
}

/** Trade wording: a keyword with it is a whole search the customer wrote, not a product name. */
const TRADE_WORDING = /批发|采购|货源|现货|代理|经销|供应|拿货|进货|整箱|批量/u;

/** "YSL Loveshine Candy Glow 5B 整箱批发" is searched as written; "小棕瓶精华50ml" fills the templates. */
export function isWholeQuery(keyword: string): boolean {
  return TRADE_WORDING.test(keyword);
}

export function runKeywords(base: KeywordsConfig, brandKeys: readonly string[], keywords: readonly string[] = [], sourcing?: unknown): KeywordsConfig {
  if (brandKeys.some(key => key.startsWith("product:"))) return productKeywords(base, brandKeys, sourcing);
  const products = keywords.filter((keyword) => !isWholeQuery(keyword));
  // A run created with a label (迪奥) keeps one entry for the brand, under the run's own key: claims
  // then carry the key the run targets, instead of the config key (dior) the target gate never sees.
  const relabelled = new Set(brandKeys.map((key) => canonicalBrandKey(base, key)).filter((key, i) => key !== brandKeys[i]));
  const brands = Object.fromEntries(Object.entries(base.brands).filter(([key]) => !relabelled.has(key)));
  for (const key of brandKeys) {
    const known = knownBrand(base, key);
    brands[key] = known
      ? { ...known, ...(products.length > 0 && { product_aliases: [...products] }) }
      : { ...brandNames(key), product_aliases: [...products], context_aliases: [], products: {}, latin_name_only: false, premium: false, official_domains: [], owner_names: [] };
  }
  return { ...base, brands };
}

/**
 * Searches are in Chinese: a brand without its Chinese name only finds English pages (Flower Knows →
 * flower shops). Free-form labels must say it, e.g. "花知晓 (Flower Knows)"; nothing is translated.
 */
export function brandNameIssue(base: KeywordsConfig, key: string): string | null {
  const known = knownBrand(base, key);
  if (known?.latin_name_only || HAN.test(known?.name_cn ?? brandNames(key).name_cn)) return null;
  return `Thiếu tên tiếng Trung của brand “${key}”. Nhập dạng 花知晓 (Flower Knows), hoặc thêm brand có name_cn vào cấu hình Từ khóa.`;
}

/** Configured brands whose `name_cn` has no Chinese character (refused when the config is saved). */
export function brandsWithoutChineseName(cfg: KeywordsConfig): string[] {
  return Object.entries(cfg.brands).filter(([, brand]) => !brand.latin_name_only && !HAN.test(brand.name_cn)).map(([key]) => key);
}
