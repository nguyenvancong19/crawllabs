import { describe, expect, it } from "vitest";
import { brandNameIssue, brandsWithoutChineseName, keywordsConfigSchema, planQueries, relevanceTermsFor, runKeywords } from "../src/index.ts";
const base = keywordsConfigSchema.parse({ brands: { lancome: { name_cn: "兰蔻", name_en: "Lancôme", product_aliases: ["小黑瓶"] } }, cities: { gz: { name_cn: "广州" } }, supplier_types: { wholesaler: { label: "Bán sỉ", terms: ["批发"] } }, templates: ["{brand_cn} {type_term} {city_cn}", "{product_alias} {type_term}"], source_overrides: { alibaba1688: { templates: ["{brand_cn} {type_term}"] } }, llm_variants: { enabled: true, max: 3 }, max_queries: 3 });
describe("run-specific brands and keywords", () => {
  it("uses the Chinese name in queries and either explicit brand name in evidence matching", () => {
    const cfg = runKeywords(base, ["橘朵 (Judydoll)"], ["son môi"]);
    expect(cfg.brands["橘朵 (Judydoll)"]).toMatchObject({ name_cn: "橘朵", name_en: "Judydoll", aliases: ["橘朵 (Judydoll)", "橘朵", "Judydoll"] });
    const targets = { brandKeys: ["橘朵 (Judydoll)"], cityKey: "gz", supplierTypes: ["wholesaler"] };
    const [query] = planQueries({ keywords: cfg, targets, sources: ["bing_cn"], extraKeywords: ["son môi"] });
    expect(query?.text).toContain("橘朵 口红");
    expect(query?.text).not.toContain("(Judydoll)");
    expect(relevanceTermsFor(cfg, targets).targetTerms).toEqual(expect.arrayContaining(["橘朵", "Judydoll"]));
    expect(runKeywords(base, ["Lancôme"]).brands["Lancôme"]?.name_cn).toBe("兰蔻");
    expect(runKeywords(base, ["Judydoll（橘朵）"]).brands["Judydoll（橘朵）"]?.name_cn).toBe("橘朵");
  });
  it("accepts new brands without mutating shared config and prioritizes the typed product", () => {
    const cfg = runKeywords(base, ["欧莱雅", "lancome"], ["温和洗面奶"]);
    expect(base.brands["欧莱雅"]).toBeUndefined();
    expect(base.brands.lancome!.product_aliases).toEqual(["小黑瓶"]);
    expect(cfg.brands.lancome!.product_aliases).toEqual(["温和洗面奶"]);
    const targets = { brandKeys: ["欧莱雅"], cityKey: "gz", supplierTypes: ["wholesaler"] };
    const planned = planQueries({ keywords: cfg, targets, sources: ["alibaba1688"], extraKeywords: ["温和洗面奶"], llmVariants: ["欧莱雅 温和洗面奶 批发"] });
    expect(planned).toContainEqual({ source: "alibaba1688", text: "欧莱雅 温和洗面奶 批发", origin: "llm" });
    expect(planned).toHaveLength(3);
    expect(relevanceTermsFor(cfg, targets).targetTerms).toContain("温和洗面奶");
    const other = runKeywords(base, ["另一品牌"]);
    expect(other.brands["欧莱雅"]).toBeUndefined();
  });
});

describe("Chinese brand names", () => {
  const base = keywordsConfigSchema.parse({
    brands: { flower_knows: { name_cn: "花知晓", name_en: "Flower Knows", aliases: ["花知晓", "Flower Knows"] } },
    cities: {},
  });

  it("accepts configured brands, their English alias and bilingual labels", () => {
    expect(brandNameIssue(base, "flower_knows")).toBeNull();
    expect(brandNameIssue(base, "Flower Knows")).toBeNull();
    expect(runKeywords(base, ["Flower Knows"]).brands["Flower Knows"]!.name_cn).toBe("花知晓");
    expect(brandNameIssue(base, "珂拉琪 (Colorkey)")).toBeNull();
  });

  it("refuses an English-only brand that is not configured", () => {
    expect(brandNameIssue(base, "Colorkey")).toMatch(/Thiếu tên tiếng Trung/);
    expect(brandsWithoutChineseName(keywordsConfigSchema.parse({ brands: { x: { name_cn: "Colorkey", name_en: "Colorkey" } }, cities: {} }))).toEqual(["x"]);
  });
});
