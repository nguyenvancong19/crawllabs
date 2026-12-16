import { z } from "zod";
import type { KeywordsConfig } from "./config.ts";

export const sourcingSchema = z.object({
  product_type: z.string().trim().min(2).max(100),
  product_terms: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  description: z.string().max(4000).default(""),
});

export function productKeywords(base: KeywordsConfig, keys: readonly string[], sourcing: unknown): KeywordsConfig {
  const input = sourcingSchema.parse(sourcing);
  const terms = [...new Set([input.product_type, ...input.product_terms])];
  const brands = Object.fromEntries(keys.map(key => [key, {
    name_cn: terms[0]!, name_en: terms[0]!, aliases: terms,
    product_aliases: terms, context_aliases: [], products: {}, latin_name_only: false,
    premium: false, official_domains: [], owner_names: [],
  }]));
  return {
    ...base, brands, query_packs: {},
    templates: ["{brand_cn} {type_term} {city_cn}", "{product_alias} {type_term} {city_cn}"],
    supplier_types: {
      ...base.supplier_types,
      wholesaler: {label:"Bán buôn",terms:["批发商","wholesaler"]},
      oem: {label:"Nhà máy OEM/ODM",terms:["生产厂家","OEM","ODM","manufacturer"]},
    },
    source_overrides: {}, llm_variants: {...base.llm_variants, enabled:false},
  };
}
