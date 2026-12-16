import { readFileSync } from "node:fs";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import { brandKeyIn, brandTermConflicts, contextNames, isAmbiguousLatin, productsIn, queryBrandName, searchNames } from "../src/brand-terms.ts";
import { keywordsConfigSchema, type KeywordsConfig } from "../src/config.ts";
import { brandKeyOf, extractionToClaims } from "../src/extraction-claims.ts";
import { planQueries, relevanceTermsFor } from "../src/keywords.ts";
import { serpDropReason } from "../src/serp-filter.ts";
import { sourcesConfigSchema } from "../src/sources-config.ts";
import { pageSignalClaims } from "../src/page-signals.ts";

const shipped = keywordsConfigSchema.parse(parse(readFileSync(new URL("../../../config/defaults/keywords.yaml", import.meta.url), "utf8")));

describe("nicknames that also mean something else", () => {
  it.each([
    "纳爱斯雕牌洗衣粉 厂家批发",
    "铅笔批发 文具 办公用品",
    "小辣椒手机 批发 广州",
    "沙漏摆件 工艺品",
    "724路公交车 广州",
    "MAC笔记本电脑 代理",
    "CT扫描 医院",
    "樱花季 旅游",
    "五花肉 批发",
  ])("never names a brand without cosmetics wording: %s", (text) => {
    expect(brandKeyIn(text, shipped)).toBeNull();
  });

  it("names the brand next to cosmetics wording", () => {
    expect(brandKeyIn("雕牌口红 专柜同款", shipped)).toBe("dior");
    expect(brandKeyIn("铅笔 护肤 黄油", shipped)).toBe("clinique");
    expect(brandKeyIn("杨树林 唇釉 现货", shipped)).toBe("ysl");
    expect(brandKeyIn("MAC口红 子弹头 批发", shipped)).toBe("mac");
    expect(brandKeyIn("CT 彩妆盘", shipped)).toBe("charlotte_tilbury");
  });

  it("leaves a nickname two brands share to the brand's own name", () => {
    expect(brandKeyIn("五花肉 高光 腮红", shipped)).toBeNull();
    expect(brandKeyIn("粉水 爽肤水 卸妆", shipped)).toBeNull();
    expect(brandKeyIn("芭比波朗 五花肉 高光", shipped)).toBe("bobbi_brown");
    expect(brandKeyIn("贝德玛粉水 卸妆水", shipped)).toBe("bioderma");
  });

  it("reads the LLM quote as the context of a bare nickname", () => {
    expect(brandKeyOf("雕牌", shipped, "雕牌洗衣粉 一箱24袋")).toBeNull();
    expect(brandKeyOf("雕牌", shipped, "雕牌口红 999 正品")).toBe("dior");
  });
});

describe("brand names by role", () => {
  it("keeps short Latin codes and nicknames out of searches", () => {
    expect(isAmbiguousLatin("MAC")).toBe(true);
    expect(isAmbiguousLatin("Dior")).toBe(true);
    expect(isAmbiguousLatin("Hourglass")).toBe(false);
    expect(isAmbiguousLatin("YSL口红")).toBe(false);
    expect(searchNames(shipped.brands.mac!)).toEqual(["魅可", "MAC Cosmetics"]);
    expect(contextNames(shipped.brands.mac!)).toEqual(expect.arrayContaining(["MAC", "子弹头", "小辣椒"]));
    expect(relevanceTermsFor(shipped, { brandKeys: ["dior"], cityKey: "guangzhou", supplierTypes: ["wholesaler"] }).targetTerms).not.toContain("雕牌");
  });

  it("searches a Latin-only brand with a Chinese category word", () => {
    expect(queryBrandName(shipped.brands.hourglass!)).toBe("Hourglass 彩妆");
    const queries = planQueries({ keywords: shipped, targets: { brandKeys: ["hourglass"], cityKey: "guangzhou", supplierTypes: ["wholesaler"] }, sources: ["baidu"] });
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.every((q) => q.text.includes("Hourglass 彩妆") || !q.text.includes("Hourglass"))).toBe(true);
    expect(queries.some((q) => /沙漏|五花肉/u.test(q.text))).toBe(false);
  });

  it("has no name that two shipped brands recognise on their own", () => {
    expect(brandTermConflicts(shipped)).toEqual([]);
    const clash: KeywordsConfig = { ...shipped, brands: { ...shipped.brands, bioderma: { ...shipped.brands.bioderma!, product_aliases: ["小黑瓶"] } } };
    expect(brandTermConflicts(clash)).toEqual([{ term: "小黑瓶", brands: ["lancome", "bioderma"] }]);
  });
});

describe("focus products", () => {
  const el = shipped.brands.estee_lauder!;

  it("tells the three Estée Lauder products apart", () => {
    expect(productsIn("小棕瓶眼霜 抗蓝光", el).map((p) => p.key)).toEqual(["anr_eye_gel"]);
    expect(productsIn("雅诗兰黛特润修护精华眼霜 双管", el).map((p) => p.key)).toEqual(["anr_eye_lift"]);
    expect(productsIn("小棕瓶 50ml 批发", el).map((p) => p.key)).toEqual(["anr_serum"]);
    expect(productsIn("小棕瓶精华 + 小棕瓶眼霜 套装", el).map((p) => p.key).sort()).toEqual(["anr_eye_gel", "anr_serum"]);
  });

  it("gives a products claim beside the brand claim", () => {
    const claims = extractionToClaims({ is_relevant: true, brands: [{ value: "YSL唇釉", quote: "YSL唇釉 小金条 批发" }] } as never, shipped);
    expect(claims.map((c) => [c.field, c.normValue])).toEqual([["brands", "ysl"], ["products", "ysl.lip"]]);
    const signals = pageSignalClaims("广州美妆批发", "现货供应雅诗兰黛小棕瓶眼霜，量大从优", shipped);
    expect(signals).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "brands", normValue: "estee_lauder" }),
      expect.objectContaining({ field: "products", normValue: "estee_lauder.anr_eye_gel", rawValue: "小棕瓶眼霜" }),
    ]));
  });

  it("ignores a page sentence that uses a nickname for something else", () => {
    expect(pageSignalClaims("纳爱斯", "雕牌洗衣粉 厂家直供 批发", shipped).filter((c) => c.field === "brands")).toEqual([]);
  });
});

describe("runs created with a brand label", () => {
  it("store the configured key, and older label runs still get claims under the label they target", async () => {
    const { canonicalBrandKey, runKeywords } = await import("../src/run-keywords.ts");
    expect(canonicalBrandKey(shipped, "迪奥")).toBe("dior");
    expect(canonicalBrandKey(shipped, "dior")).toBe("dior");
    expect(canonicalBrandKey(shipped, "某某新品牌 (Some Brand)")).toBe("某某新品牌 (Some Brand)");
    const labelRun = runKeywords(shipped, ["迪奥"]);
    expect(Object.keys(labelRun.brands)).not.toContain("dior");
    expect(brandKeyIn("迪奥口红批发", labelRun)).toBe("迪奥");
    expect(brandKeyIn("迪奥口红批发", runKeywords(shipped, ["dior"]))).toBe("dior");
  });
});

describe("search results that name a brand by its short code", () => {
  const filter = sourcesConfigSchema.parse(parse(readFileSync(new URL("../../../config/defaults/sources.yaml", import.meta.url), "utf8"))).website.serp_filter;
  const terms = relevanceTermsFor(shipped, { brandKeys: ["mac"], cityKey: "guangzhou", supplierTypes: ["wholesaler"] });
  const drop = (title: string) => serpDropReason({ host: "gz-mz.cn", title, snippet: "" }, filter, terms, false);

  it("keeps MAC next to cosmetics wording, drops MAC laptops", () => {
    expect(drop("MAC口红 子弹头 批发 广州")).toBeNull();
    expect(drop("MAC笔记本电脑 批发 广州")).toBe("no_brand_mention");
  });
});


describe("October 2026 target products", () => {
  const ysl = shipped.brands.ysl!;
  const el = shipped.brands.estee_lauder!;
  const keys = (text: string, brand = ysl) => productsIn(text, brand).map((p) => [p.key, [...p.variants]]);

  it("reads YSL Loveshine Candy Glow and its 5B / 7B shades", () => {
    expect(keys("YSL Loveshine Candy Glow 5B 整箱批发")).toEqual([["candy_glow", ["5B"]]]);
    expect(keys("圣罗兰 Candy Glow #7B Nude Pleasure 现货")).toEqual([["candy_glow", ["7B"]]]);
    expect(keys("Candy Glow 5B/7B 两色")).toEqual([["candy_glow", ["5B", "7B"]]]);
    expect(keys("Candy Glow Nude Crush")).toEqual([["candy_glow", ["5B"]]]);
  });

  it("never reads Candy Glaze or the Loveshine Lip Oil Stick as Candy Glow", () => {
    expect(keys("YSL Candy Glaze 5B 批发")).toEqual([]);
    expect(keys("YSL Loveshine Lip Oil Stick 7B 现货")).toEqual([]);
    expect(keys("Candy Glaze 和 Candy Glow 5B 都有")).toEqual([["candy_glow", ["5B"]]]);
  });

  it("reads the Estée Lauder serum 50ml and the eye gel 15ml", () => {
    expect(keys("雅诗兰黛小棕瓶精华50ml 批发", el)).toEqual([["anr_serum", ["50ml"]]]);
    expect(keys("雅诗兰黛小棕瓶眼霜15ml 现货", el)).toEqual([["anr_eye_gel", ["15ml"]]]);
    expect(keys("Advanced Night Repair Eye Supercharged Gel-Crème 15ml", el)).toEqual([["anr_eye_gel", ["15ml"]]]);
  });

  it("gives a product_variants claim beside the product", () => {
    const claims = extractionToClaims({ is_relevant: true, brands: [{ value: "YSL Loveshine Candy Glow", quote: "YSL Loveshine Candy Glow 5B 7B 整箱批发" }] } as never, shipped);
    expect(claims.map((c) => [c.field, c.normValue])).toEqual([
      ["brands", "ysl"], ["products", "ysl.candy_glow"], ["product_variants", "ysl.candy_glow.5B"], ["product_variants", "ysl.candy_glow.7B"],
    ]);
  });
});
