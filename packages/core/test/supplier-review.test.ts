import { describe, expect, it } from "vitest";
import { reviewSupplier, supplierFollowLinks, preservesProduct } from "../src/supplier-review.ts";
import { keywordsConfigSchema } from "../src/config.ts";
import { planQueries } from "../src/keywords.ts";
import { pipelineCfg, targets } from "./fixtures.ts";
const keywords = keywordsConfigSchema.parse({ brands: { lancome: { name_cn: "兰蔻", name_en: "Lancome" } }, cities: {} });
const intent = { brandKeys: ["lancome"], keywords: ["son môi"] };
describe("supplier verification", () => {
  it("accepts product evidence without requiring contact information", () => {
    expect(reviewSupplier("<title>兰蔻口红批发</title><p>本公司供应兰蔻唇膏</p>", keywords, intent).status).toBe("accepted");
  });
  it.each(["兰蔻洗面奶批发", "雅诗兰黛口红批发"])("does not accept a mismatched product or brand: %s", text => {
    expect(reviewSupplier(`<title>${text}</title>`, keywords, intent).status).toBe("pending");
  });
  it("rejects machinery even when generic product text occurs below the headline", () => {
    expect(reviewSupplier("<title>兰蔻口红灌装机</title><p>口红</p><p>联系我们</p>", keywords, intent)).toMatchObject({ status: "rejected", code: "WRONG_PRODUCT_FORM" });
  });
  it("only follows explicitly labelled external company websites from directories", () => {
    const html = '<a href="https://supplier.cn/">官方网站</a><a href="/contact">联系我们</a><a href="https://advertiser.cn/">广告</a><a href="javascript:alert(1)">官网</a>';
    expect(supplierFollowLinks(html, "https://directory.cn/", 4, true)).toEqual(["https://supplier.cn/"]);
    expect(supplierFollowLinks(html, "https://directory.cn/", 4, false)).toEqual(["https://directory.cn/contact"]);
  });
  it("bounds and deduplicates follow-up pages", () => {
    expect(supplierFollowLinks('<a href="/contact">联系</a><a href="/products">产品中心</a><a href="/products#x">产品中心</a>', "https://supplier.cn/item", 1, false)).toEqual(["https://supplier.cn/products"]);
  });
  it("preserves the product in Chinese rule queries without a configured LLM", () => {
    const queries = planQueries({ keywords: pipelineCfg.keywords, targets, sources: ["bing_cn"], extraKeywords: ["son môi"], llmVariants: ["兰蔻洗面奶批发广州"] });
    expect(queries.some(q => q.text.includes("口红"))).toBe(true);
    expect(queries.every(q => preservesProduct(q.text, ["son môi"]))).toBe(true);
  });
});
