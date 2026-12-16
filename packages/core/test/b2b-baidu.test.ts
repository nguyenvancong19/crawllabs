import { describe, expect, it } from "vitest";

import { b2bShopClaims, b2bShopGroup, b2bShopId, b2bShopUrl } from "../src/b2b-baidu.ts";

describe("爱采购 shop URLs", () => {
  it("reduces shop tabs and redirects to the canonical shop", () => {
    expect(b2bShopUrl("https://b2b.baidu.com/shop/29824408")).toBe("https://b2b.baidu.com/shop/29824408");
    expect(b2bShopUrl("https://b2b.baidu.com/shop/123456/about?x=1")).toBe("https://b2b.baidu.com/shop/123456");
    const jump = `https://b2b.baidu.com/b2bsearch/jump?url=${encodeURIComponent("https://b2b.baidu.com/shop/777777/contact")}&query=x`;
    expect(b2bShopUrl(jump)).toBe("https://b2b.baidu.com/shop/777777");
    expect(b2bShopGroup(b2bShopId(jump)!)).toBe("dir:b2b.baidu:777777");
  });

  it("rejects look-alike hosts, other ports and pages that are not a shop", () => {
    expect(b2bShopId("https://b2b.baidu.com.evil.cn/shop/123456")).toBeNull();
    expect(b2bShopId("https://b2b.baidu.com:444/shop/123456")).toBeNull();
    expect(b2bShopId("http://b2b.baidu.com/shop/123456")).toBeNull();
    expect(b2bShopId("https://b2b.baidu.com/land?lid=1")).toBeNull();
    expect(b2bShopId(`https://b2b.baidu.com/b2bsearch/jump?url=${encodeURIComponent("https://b2bwork.baidu.com/land?lid=1")}`)).toBeNull();
    expect(b2bShopId("not a url")).toBeNull();
  });
});

describe("爱采购 shop profile", () => {
  const html =
    '<html><script>window.__data={"shop":{"address":"","legalPerson":"\\u53f2\\u7406","regCapital":"2000\\u4e07\\u5143"},' +
    '"info":{"address":"\\u5e7f\\u5dde\\u5e02\\u767d\\u4e91\\u533a\\u77f3\\u4e95\\u8857\\u9053\\"8\\"\\u53f7"}}</script></html>';

  it("reads the company name from the title and the facts embedded as JSON", () => {
    const claims = b2bShopClaims("https://b2b.baidu.com/shop/123456", html, "广州某某化妆品有限公司 - 百度爱采购");

    expect(claims.map((c) => [c.field, c.rawValue])).toEqual([
      ["company_name", "广州某某化妆品有限公司"],
      ["address", '广州市白云区石井街道"8"号'],
      ["legal_representative", "史理"],
      ["registered_capital", "2000万元"],
    ]);
    expect(claims[1]!.quote).toContain('"address"');
  });

  it("reads nothing outside a shop page", () => {
    expect(b2bShopClaims("https://a.cn/shop/123456", html, "X - 百度爱采购")).toEqual([]);
    expect(b2bShopClaims("https://b2b.baidu.com/shop/123456", "<html></html>", "百度爱采购")).toEqual([]);
  });
});
