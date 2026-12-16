import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import { normalizeClaim } from "../src/claim-norm.ts";
import { keywordsConfigSchema } from "../src/config.ts";
import { acceptVariant, keywordSetSha256, normalizeQuery, planQueries, querySha256, relevanceTermsFor } from "../src/keywords.ts";
import { hammingDistance, htmlToText, simhash64, siteOf, subpageLinks } from "../src/page.ts";
import { bucketOf, durationSeconds, sourcesConfigSchema } from "../src/sources-config.ts";

const defaults = (name: string) => parse(readFileSync(fileURLToPath(new URL(`../../../config/defaults/${name}`, import.meta.url)), "utf8"));
const keywords = keywordsConfigSchema.parse(defaults("keywords.yaml"));
const targets = { brandKeys: ["estee_lauder", "lancome"], cityKey: "guangzhou", supplierTypes: ["wholesaler", "distributor"] };

describe("keyword wave", () => {
  it("puts extras first, alternates brands and templates, de-duplicates and caps", () => {
    const queries = planQueries({ keywords, targets, sources: ["baidu"], extraKeywords: ["  雅诗兰黛   批发 广州 ", "兰蔻货源 广州"] });

    expect(queries).toHaveLength(30);
    expect(queries.slice(0, 2)).toEqual([
      { source: "baidu", text: "雅诗兰黛 批发 广州", origin: "extra" },
      { source: "baidu", text: "兰蔻货源 广州", origin: "extra" },
    ]);
    // "雅诗兰黛 批发 广州" also comes out of the first template; it is kept once.
    expect(queries.filter((q) => q.text === "雅诗兰黛 批发 广州")).toHaveLength(1);
    const templated = queries.filter((q) => q.origin === "template").map((q) => q.text);
    // Round-robin: the first expansion of every template, then the second… (the 1st one duplicates an extra).
    expect(templated.slice(0, 4)).toEqual(["雅诗兰黛 广州 批发", "小棕瓶 批发 广州", "雅诗兰黛 广州 化妆品 批发", "兰蔻 批发 广州"]);
    expect(templated.some((text) => text.includes("兰蔻"))).toBe(true);
  });

  it("keeps validated LLM variants within the cap for every source and uses the 1688 template override", () => {
    const queries = planQueries({
      keywords: { ...keywords, max_queries: 200 },
      targets,
      sources: ["bing_cn", "alibaba1688"],
      llmVariants: ["兰蔻小黑瓶 一级代理 广州", "化妆品批发市场", "雅诗兰黛"],
    });
    const bing = queries.filter((q) => q.source === "bing_cn");
    const ali = queries.filter((q) => q.source === "alibaba1688");

    expect(bing.filter((q) => q.origin === "llm").map((q) => q.text)).toEqual(["兰蔻小黑瓶 一级代理 广州"]);
    expect(ali.filter((q) => q.origin === "llm").map((q) => q.text)).toEqual(["兰蔻小黑瓶 一级代理 广州"]);
    expect(ali.filter((q) => q.origin === "template").every((q) => !q.text.includes("广州"))).toBe(true);
    expect(ali.find((q) => q.origin === "template")!.text).toBe("雅诗兰黛 小棕瓶");
    // AI variants get space under the cap, including sources with custom templates.
    expect(planQueries({ keywords, targets, sources: ["baidu"], llmVariants: ["兰蔻小黑瓶 一级代理 广州"] }).some((q) => q.origin === "llm")).toBe(true);
    expect(acceptVariant("小棕瓶 总代理", keywords, targets)).toBe(true);
  });

  it.each(["雅诗兰黛 批发 site:1688.com", "雅诗兰黛 批发 -高仿", "https://a.cn 雅诗兰黛 批发", "雅诗兰黛 <b>批发</b>", "雅诗兰黛\n批发", `雅诗兰黛 批发 ${"广州".repeat(30)}`])(
    "rejects the generated query %j",
    (text) => {
      expect(acceptVariant(text, keywords, targets)).toBe(false);
    },
  );

  it("plans queries for any administrative area, not only configured cities", () => {
    const district = planQueries({ keywords, targets: { ...targets, cityKey: "440106" }, sources: ["baidu"] });

    expect(district.some((q) => q.text.includes("广州天河区"))).toBe(true);
    expect(relevanceTermsFor(keywords, { ...targets, cityKey: "4403" }).cityTerms).toEqual(["深圳", "深圳市"]);
  });

  it("fingerprints the frozen set independent of order and normalises text", () => {
    const qs = planQueries({ keywords, targets, sources: ["baidu"] });

    expect(keywordSetSha256([...qs].reverse())).toBe(keywordSetSha256(qs));
    expect(querySha256("ＥＬ  批发")).toBe(querySha256("el 批发"));
    expect(normalizeQuery(" a\u3000 b ")).toBe("a b");
    expect(() => planQueries({ keywords, targets: { ...targets, cityKey: "nowhere" }, sources: ["baidu"] })).toThrow(/Unknown city/);
  });

  it("derives relevance terms from the run targets", () => {
    const terms = relevanceTermsFor(keywords, targets);

    expect(terms.targetTerms).toEqual(expect.arrayContaining(["雅诗兰黛", "Estée Lauder", "小黑瓶"]));
    expect(terms.typeTerms).toEqual(expect.arrayContaining(["批发", "总代理"]));
    expect(terms.cityTerms).toEqual(["广州", "广州", "广州市"]);
  });
});

describe("page helpers", () => {
  const html = `<html><head><title> 某某公司 </title><style>.x{}</style></head><body>
    <script>var phone = "13800000000";</script>
    <h1>广州某某</h1><p>电话：020-1</p>
    <a href="/contact.html">联系 我们</a><a href="https://www.a.cn/about">关于我们</a>
    <a href="https://other.cn/联系我们">联系我们</a><a href="javascript:void(0)">联系方式</a>
    <a href="/news">新闻</a><a href="#top">联系我们</a></body></html>`;

  it("extracts readable text without scripts", () => {
    expect(htmlToText(html)).toEqual({ title: "某某公司", text: expect.stringContaining("广州某某") });
    expect(htmlToText(html).text).not.toContain("13800000000");
  });

  it("follows only same-site sub-pages, up to the limit", () => {
    expect(subpageLinks(html, "https://a.cn/", ["联系我们", "关于我们", "联系方式"], 5)).toEqual(["https://a.cn/contact.html", "https://a.cn/about"]);
    expect(subpageLinks(html, "https://a.cn/", ["联系我们"], 1)).toEqual(["https://a.cn/contact.html"]);
    expect(subpageLinks(html, "https://a.cn/", ["联系我们"], 0)).toEqual([]);
    expect(siteOf("http://127.0.0.1:8080/x")).toBe("127.0.0.1");
    expect(siteOf("https://shop.example.com.cn/")).toBe("example.com.cn");
  });

  it("gives near-identical texts close simhashes", () => {
    const base = "广州某某贸易有限公司专营雅诗兰黛兰蔻化妆品批发，欢迎来电咨询，地址广州市越秀区解放南路8号。".repeat(3);
    const near = simhash64(`${base}更新`);
    const far = simhash64("深圳市宝安区西乡街道某电子科技有限公司生产数据线充电器移动电源。".repeat(3));

    expect(hammingDistance(simhash64(base), near)).toBeLessThanOrEqual(3);
    expect(hammingDistance(simhash64(base), far)).toBeGreaterThan(10);
    expect(simhash64("")).toBe(0n);
    expect(simhash64(base)).toBeGreaterThanOrEqual(-(2n ** 63n));
  });
});

describe("claim normalisation", () => {
  it.each([
    ["phone", "020-8765 4321", "+862087654321", { valid: true, kind: "fixed", area_code: "020" }],
    ["phone", "12345", null, { valid: false }],
    ["uscc", " 91440101ma59tnf34q ", "91440101MA59TNF34Q", { valid: true }],
    ["website", "https://www.a.com.cn/x", "a.com.cn", {}],
    ["wechat", " WX ID ", "wxid", {}],
    ["legal_name", "某某公司", null, {}],
  ])("%s %s", (field, raw, norm, attrs) => {
    expect(normalizeClaim(field, raw)).toEqual({ normValue: norm, attrs });
  });

  it("keeps attributes from the rule extractor", () => {
    expect(normalizeClaim("address", "广州市", { role: "office" })).toEqual({ normValue: null, attrs: { role: "office" } });
  });
});

describe("sources config", () => {
  it("parses the defaults and converts rates to buckets", () => {
    const cfg = sourcesConfigSchema.parse(defaults("sources.yaml"));

    expect(cfg.website.per_domain.rate).toEqual({ per: "6s", count: 1 });
    expect(bucketOf(cfg.website.per_domain.rate)).toEqual({ capacity: 1, refillPerSec: 1 / 6 });
    expect(cfg.baidu).toMatchObject({ mode: "standard", language: "zh_CN", location_code: 2156 });
    expect(durationSeconds("2h")).toBe(7_200);
    expect(() => durationSeconds("soon")).toThrow(/Invalid duration/);
  });
});
