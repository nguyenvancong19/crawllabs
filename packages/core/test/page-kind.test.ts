import { describe, expect, it } from "vitest";

import { keywordsConfigSchema } from "../src/config.ts";
import { classifyPage } from "../src/page-kind.ts";
import { sourcesConfigSchema } from "../src/sources-config.ts";

const cfg = sourcesConfigSchema.parse({}).website.page_kind;
const keywords = keywordsConfigSchema.parse({
  brands: { estee_lauder: { name_cn: "雅诗兰黛", name_en: "Estee Lauder", official_domains: ["esteelauder.com.cn"] } },
  cities: {},
});
const kind = (url: string, title: string | null = "广州美妆贸易有限公司", html = "<p>主营雅诗兰黛</p>") =>
  classifyPage({ url, title, html }, cfg, keywords)?.kind ?? null;

describe("classifyPage", () => {
  it("recognises the brand's own site, including sub-domains, unless brand sites are kept", () => {
    expect(kind("https://www.esteelauder.com.cn/product/1")).toBe("brand_official");
    expect(kind("https://m.esteelauder.com.cn/")).toBe("brand_official");
    expect(kind("https://esteelauder.com.cn.evil.cn/")).toBeNull();
    // The shipped YAML keeps them (they become "Chủ thương hiệu"); versions saved earlier still exclude them.
    const kept = { ...cfg, exclude_brand_official: false };
    expect(classifyPage({ url: "https://www.esteelauder.com.cn/", title: null, html: "" }, kept, keywords)).toBeNull();
  });

  it("does not let a news footer with 联系我们 turn an article into a company page", () => {
    const footer = "<h1>雅诗兰黛小棕瓶新品上市</h1><p>正文</p><footer>关于我们 联系我们</footer>";
    expect(kind("https://media.cn/article/2026/1.html", "雅诗兰黛小棕瓶新品上市", footer)).toBe("editorial");
    expect(kind("https://gz-meizhuang.cn/news/1.html", "公司简介 - 广州美妆贸易有限公司", "<h1>公司简介</h1>")).toBeNull();
  });

  it("recognises job ads by host or title, but not a supplier site linking to its jobs page", () => {
    expect(kind("https://www.liepin.com/job/1.shtml")).toBe("recruitment");
    expect(kind("https://a.cn/x", "雅诗兰黛专柜导购招聘 - 广州")).toBe("recruitment");
    expect(kind("https://a.cn/", "广州美妆贸易有限公司", "<p>主营雅诗兰黛</p><a href='/jobs'>人才招聘</a>")).toBeNull();
  });

  it("recognises news and blog pages by host, path, title or declared type", () => {
    expect(kind("https://news.sina.com.cn/c/2026-10-01/doc.shtml")).toBe("editorial");
    expect(kind("https://a.cn/news/2026/1.html", null)).toBe("editorial");
    expect(kind("https://a.cn/p/1", "雅诗兰黛小棕瓶好用吗？真实测评")).toBe("editorial");
    expect(kind("https://a.cn/p/1", null, '<script type="application/ld+json">{"@graph":[{"@type":"NewsArticle"}]}</script>')).toBe("editorial");
    expect(kind("https://a.cn/p/1", null, '<meta property="og:type" content="Article">')).toBe("editorial");
  });

  it("leaves supplier pages alone", () => {
    expect(kind("https://gz-meizhuang.cn/")).toBeNull();
    expect(kind("https://gz-meizhuang.cn/contact.html", "联系我们")).toBeNull();
    expect(kind("https://gz-meizhuang.cn/", null, '<script type="application/ld+json">{broken</script>')).toBeNull();
    expect(kind("not a url")).toBeNull();
  });
});

describe("page_kind config", () => {
  it("refuses a pattern RE2 cannot compile when the config is saved", () => {
    expect(sourcesConfigSchema.safeParse({ website: { page_kind: { editorial_title: "[broken" } } }).success).toBe(false);
    expect(sourcesConfigSchema.safeParse({ website: { page_kind: { editorial_title: "测评|开箱" } } }).success).toBe(true);
  });
});
