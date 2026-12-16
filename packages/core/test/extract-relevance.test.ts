import { describe, expect, it } from "vitest";

import { extractRuleClaims, type RuleClaim } from "../src/extract-rules.ts";
import { canon } from "../src/normalize/text.ts";
import { relevance, type RelevanceTerms } from "../src/relevance.ts";

const PAGE = `
<html><head>
<script type="application/ld+json">
{"@context":"https://schema.org","@graph":[
 {"@type":"Organization","name":"广州某某贸易有限公司","telephone":"020-87654321","taxID":"91440101MA59TNF34Q"},
 {"@type":"Product","name":"雅诗兰黛小棕瓶 50ml","offers":{"price":"498.00","priceCurrency":"CNY"}}]}
</script></head>
<body>
<div class="contact">
  <p>公司名称：广州某某贸易有限公司 电话：020-8765 4321</p>
  <p>手机：138 0013 8000（微信同号）</p>
  <p>全国热线：400-123-4567</p>
  <p>统一社会信用代码：91440101MA59TNF34Q</p>
  <a href="tel:+8613800138000">拨打电话</a>
</div>
<footer>
  <p>办公地址：广州市越秀区解放南路8号A栋 电话：020-87654321</p>
  <p>工厂地址：广州市白云区石井街道庆丰路1号</p>
  <p>技术支持：某某网络 地址：深圳市南山区科技园</p>
</footer>
</body></html>
`;

function fields(claims: readonly RuleClaim[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const c of claims) (out[c.field] ??= []).push(c.rawValue);
  return out;
}

describe("extractRuleClaims", () => {
  const claims = extractRuleClaims(PAGE);

  it("extracts labelled contact fields", () => {
    const found = fields(claims);

    expect(found.legal_name).toContain("广州某某贸易有限公司");
    expect(found.phone).toEqual(expect.arrayContaining(["020-8765 4321", "138 0013 8000", "400-123-4567", "+8613800138000"]));
    expect(found.uscc).toEqual(["91440101MA59TNF34Q"]);
  });

  it("keeps footer address roles and skips the web vendor line", () => {
    const addresses = new Map(claims.filter((c) => c.field === "address").map((c) => [c.rawValue, c.attrs.role]));

    expect(addresses.get("广州市越秀区解放南路8号A栋")).toBe("office");
    expect(addresses.get("广州市白云区石井街道庆丰路1号")).toBe("factory");
    expect([...addresses.keys()].some((a) => a.includes("深圳"))).toBe(false);
  });

  it("reads JSON-LD organization and product price", () => {
    expect(claims.some((c) => c.field === "company_name" && c.rawValue === "广州某某贸易有限公司")).toBe(true);
    expect(claims.find((c) => c.field === "price_info")?.rawValue).toBe("雅诗兰黛小棕瓶 50ml: 498.00 CNY");
  });

  it("only quotes text that is on the page", () => {
    const page = canon(PAGE);

    for (const item of claims) expect(page, JSON.stringify(item)).toContain(canon(item.quote));
  });

  it("reads labels that close a bracket", () => {
    const found = fields(extractRuleClaims("<p>[企业名称]菁纯(广州)科技有限公司</p><p>地址】广州市越秀区东风东路753号906房</p>"));
    expect(found.legal_name).toEqual(["菁纯(广州)科技有限公司"]);
    expect(found.address).toEqual(["广州市越秀区东风东路753号906房"]);
  });

  it("extracts Douyin and Xiaohongshu accounts the page names", () => {
    const found = fields(extractRuleClaims("<p>抖音号：meiyuan_888</p><p>小红书ID: 5f3a2b1c</p><p>关注我们的抖音直播</p>"));

    expect(found.douyin).toEqual(["meiyuan_888"]);
    expect(found.xiaohongshu).toEqual(["5f3a2b1c"]);
  });

  it("ignores unlabelled numbers", () => {
    expect(extractRuleClaims("<p>订单号 13800138000 价格 0201234567</p>")).toEqual([]);
  });

  it("skips malformed JSON-LD and keeps fragments without a body", () => {
    const html = '<script type="application/ld+json">{oops</script><p>电话：020-87654321</p>';

    expect(fields(extractRuleClaims(html)).phone).toEqual(["020-87654321"]);
  });
});

const TERMS: RelevanceTerms = {
  targetTerms: ["雅诗兰黛", "estee lauder", "小棕瓶", "兰蔻"],
  typeTerms: ["批发", "总代理", "贸易"],
  cityTerms: ["广州"],
};

describe("relevance", () => {
  it.each([
    ["广州雅诗兰黛小棕瓶批发，一件代发", 1],
    ["Estee Lauder wholesale 批发", 0.8],
    ["雅诗兰黛专柜正品", 0.6],
    ["广州化妆品批发 OEM factory", 0],
    ["我们不销售雅诗兰黛，只做国产品牌 批发 广州", 0],
    ["雅诗兰黛刷 化妆刷批发 广州", 0],
    ["", 0],
  ])("%s → %d", (text, expected) => {
    expect(relevance(text, TERMS)).toBeCloseTo(expected);
  });

  it("needs word boundaries for Latin terms", () => {
    const terms: RelevanceTerms = { targetTerms: ["el"], typeTerms: [], cityTerms: [] };

    expect(relevance("hotel supplies", terms)).toBe(0);
    expect(relevance("EL wholesale", terms)).toBeCloseTo(0.6);
  });
});
