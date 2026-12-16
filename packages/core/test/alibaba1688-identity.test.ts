import { describe, expect, it } from "vitest";
import { assess1688Keyword, type Search1688Identity } from "../src/alibaba1688-identity.ts";
import { planQueries, keywordsConfigSchema } from "../src/index.ts";
const identity: Search1688Identity = { brands: [["酵色", "Joocyee"]], products: [["口红", "唇膏", "lipstick"]], modifiers: ["批发", "贸易", "佛山", "供应商"] };
describe("1688 keyword identity", () => {
  it("accepts only equivalent representation or the same proven brand/product core", () => {
    expect(assess1688Keyword("酵色 口红", "酵色+口红", identity)).toBe("format");
    expect(assess1688Keyword("酵色 口红 批发", "酵色口红", identity)).toBe("core");
    expect(assess1688Keyword("酵色 口红", "Joocyee lipstick 佛山贸易", identity)).toBe("core");
    for (const wrong of ["兰蔻口红", "酵色洗面奶", "口红批发", "酵色口红 灌装机", "酵色口红 广州", "酵色口红 兰蔻"]) expect(assess1688Keyword("酵色口红", wrong, identity), wrong).toBe("different");
  });
  it("preserves literal plus in names and never uses fuzzy matching", () => {
    const item = { brands: [["C++"]], products: [["A+B"]], modifiers: [] };
    expect(assess1688Keyword("C++ A+B", "C A B", item)).toBe("different");
    expect(assess1688Keyword("酵色 口红", "酵色 口红 SPF50+", identity)).toBe("different");
    expect(assess1688Keyword("酵色口红", "酵色口红批发")).toBe("different");
  });
  it("requires the same brand group when more than one brand is selected", () => {
    expect(assess1688Keyword("酵色 口红", "兰蔻 口红", { ...identity, brands: [...identity.brands, ["兰蔻"]] })).toBe("different");
  });
  it("puts brand/product first regardless of selecting one or four supplier types, leaving SERP unchanged", () => {
    const cfg = keywordsConfigSchema.parse({ brands: { brand: { name_cn: "酵色", name_en: "Joocyee" } }, cities: { fs: { name_cn: "佛山" } } });
    const input = { keywords: cfg, targets: { brandKeys: ["brand"], cityKey: "fs", supplierTypes: ["wholesaler", "distributor", "trading", "supply_chain"] }, sources: ["alibaba1688", "bing_cn"], extraKeywords: ["son môi"], maxQueriesPerSource: 5 };
    const queries = planQueries(input);
    expect(queries.find(q => q.source === "alibaba1688")?.text).toBe("酵色 口红");
    expect(planQueries({ ...input, targets: { ...input.targets, supplierTypes: ["wholesaler"] } })[0]?.text).toBe("酵色 口红");
    expect(queries.find(q => q.source === "bing_cn")?.text).toContain("佛山");
  });
});
it("keeps extra product attributes significant while allowing supplier modifiers to differ", () => {
  expect(assess1688Keyword("酵色 温和口红 批发", "酵色温和口红", identity)).toBe("core");
  expect(assess1688Keyword("酵色 温和口红 批发", "酵色口红", identity)).toBe("different");
});
