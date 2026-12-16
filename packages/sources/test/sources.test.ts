import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { keywordsConfigSchema, sourcesConfigSchema } from "@sourcinghub/core";
import { createFetcher, type FetchedPage } from "@sourcinghub/infra";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isBaiduLink, resolveBaiduLink } from "../src/baidu-link.ts";
import { DataForSeoClient, DataForSeoError, engineOf } from "../src/dataforseo.ts";
import { analyzePage } from "../src/website.ts";

type Reply = { status?: number; body: unknown };

function fakeFetch(replies: Reply[], seen: { url: string; init?: RequestInit }[]): typeof fetch {
  return async (input, init) => {
    seen.push({ url: String(input), ...(init && { init }) });
    const reply = replies.shift();
    if (!reply) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  };
}

const envelope = (task: Record<string, unknown>, status_code = 20000) => ({ status_code, status_message: "x", tasks: [{ status_message: "x", ...task }] });
const params = { keyword: "雅诗兰黛 批发 广州", locationCode: 2156, languageCode: "zh_CN", depth: 50, tag: "run:1:ql:2" };

describe("DataForSEO client", () => {
  it("posts with basic auth and the documented body, then polls until ready", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const client = new DataForSeoClient({
      login: "me",
      password: "pw",
      baseUrl: "https://dfs.test/",
      fetch: fakeFetch(
        [
          { body: envelope({ id: "t1", status_code: 20100, cost: 0.0025 }) },
          { body: envelope({ id: "t1", status_code: 40602 }) },
          {
            body: envelope({
              id: "t1",
              status_code: 20000,
              result: [{ items: [{ type: "organic", rank_absolute: 1, url: "https://a.cn/", title: "A" }, { type: "paid", url: "" }, { type: "related_searches" }] }],
            }),
          },
        ],
        seen,
      ),
    });

    expect(await client.postTask("baidu", params)).toEqual({ taskId: "t1", costUsd: 0.0025 });
    expect(await client.getTask("baidu", "t1")).toEqual({ status: "pending" });
    expect(await client.getTask("baidu", "t1")).toEqual({
      status: "ok",
      items: [{ type: "organic", rankAbsolute: 1, url: "https://a.cn/", title: "A", description: null, domain: null }],
    });
    expect(seen[0]!.url).toBe("https://dfs.test/v3/serp/baidu/organic/task_post");
    expect(new Headers(seen[0]!.init?.headers).get("authorization")).toBe(`Basic ${Buffer.from("me:pw").toString("base64")}`);
    expect(JSON.parse(String(seen[0]!.init?.body))).toEqual([
      { keyword: params.keyword, location_code: 2156, language_code: "zh_CN", depth: 50, max_crawl_pages: 5, tag: "run:1:ql:2" },
    ]);
    expect(seen[1]!.url).toBe("https://dfs.test/v3/serp/baidu/organic/task_get/advanced/t1");
  });

  it("maps provider and transport errors, and finds a ready task by tag", async () => {
    const client = (replies: Reply[]) => new DataForSeoClient({ login: "a", password: "b", fetch: fakeFetch(replies, []) });

    const funds = await client([{ body: envelope({ id: "x", status_code: 40210 }) }]).postTask("bing", params).catch((e: unknown) => e);
    expect(funds).toBeInstanceOf(DataForSeoError);
    expect(funds).toMatchObject({ code: 40210, retryable: false });

    const auth = await client([{ status: 401, body: { status_code: 40100, status_message: "not authorized" } }]).getTask("bing", "t").catch((e: unknown) => e);
    expect(auth).toMatchObject({ code: 40100, retryable: false });

    const network = await client([]).getTask("bing", "t").catch((e: unknown) => e);
    expect(network).toMatchObject({ code: 0, retryable: true });

    const ready = client([{ body: envelope({ id: "list", status_code: 20000, result: [{ id: "a", tag: "other" }, { id: "b", tag: "run:1:ql:2" }] }) }]);
    expect(await ready.findReadyTask("baidu", "run:1:ql:2")).toBe("b");

    const live = client([{ body: envelope({ id: "l", status_code: 20000, cost: 0.004, result: [{ items: [] }] }) }]);
    expect(await live.live("bing", params)).toEqual({ items: [], costUsd: 0.004 });
    expect(engineOf("bing_cn")).toBe("bing");
    expect(() => engineOf("website")).toThrow();
  });

  it("reads 40102 (no search results) as an empty result, never as an account problem", async () => {
    const client = (replies: Reply[]) => new DataForSeoClient({ login: "a", password: "b", fetch: fakeFetch(replies, []) });
    expect(await client([{ body: envelope({ id: "t", status_code: 40102 }) }]).getTask("bing", "t")).toEqual({ status: "ok", items: [] });
    expect(await client([{ body: envelope({ id: "l", status_code: 40102, cost: 0.002 }) }]).live("bing", params)).toEqual({ items: [], costUsd: 0.002 });
    expect(new DataForSeoError(40102, "No Search Results.").accountProblem).toBe(false);
    expect(new DataForSeoError(40501, "Invalid Field").accountProblem).toBe(false);
    for (const code of [40100, 40104, 40200, 40210]) expect(new DataForSeoError(code, "x").accountProblem).toBe(true);
  });
});

describe("Baidu links", () => {
  let server: Server;
  let base: string;
  let port: number;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url?.startsWith("/redirect")) return res.writeHead(302, { location: "https://target.example.cn/page" }).end();
      if (req.url?.startsWith("/meta")) return res.end('<noscript><META content="0;URL=\'https://meta.example.cn/x?a=1&amp;b=2\'" http-equiv="refresh"></noscript>');
      if (req.url?.startsWith("/js")) return res.end('<script>window.location.replace("https://js.example.cn/")</script>');
      res.end("<p>nothing</p>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  it("recognises Baidu result links only", () => {
    expect(isBaiduLink("https://www.baidu.com/link?url=abc")).toBe(true);
    expect(isBaiduLink("https://www.baidu.com/s?wd=x")).toBe(false);
    expect(isBaiduLink("https://evilbaidu.com/link?url=abc")).toBe(false);
  });

  it("reads Baidu's own answer without following it, and reports verification pages as blocked", async () => {
    // A stub fetcher: the loopback server stands in for baidu.com, the targets are never contacted.
    const real = createFetcher({ allowAddress: (ip) => ip === "127.0.0.1", allowedPorts: [port] });
    const requested: { path: string; follow: boolean | undefined }[] = [];
    const fetcher = {
      fetch: async (url: string, init?: { followRedirects?: boolean }): Promise<FetchedPage> => {
        const path = new URL(url).searchParams.get("path") ?? "/";
        requested.push({ path, follow: init?.followRedirects });
        const redirect = (location: string): FetchedPage => ({ url, finalUrl: url, status: 302, headers: { location }, contentType: null, body: new Uint8Array(), redirects: [] });
        if (path === "/redirect") return redirect("https://target.example.cn/page");
        if (path === "/wappass") return redirect("https://wappass.baidu.com/static/captcha/tuxing.html");
        const page = await real.fetch(`${base}${path}`);
        return { ...page, url, finalUrl: url };
      },
      close: () => real.close(),
    };
    const link = (path: string) => `https://www.baidu.com/link?url=x&path=${path}`;

    expect(await resolveBaiduLink(link("/redirect"), fetcher)).toEqual({ kind: "target", url: "https://target.example.cn/page" });
    expect(await resolveBaiduLink(link("/meta"), fetcher)).toEqual({ kind: "target", url: "https://meta.example.cn/x?a=1&b=2" });
    expect(await resolveBaiduLink(link("/js"), fetcher)).toEqual({ kind: "target", url: "https://js.example.cn/" });
    expect(await resolveBaiduLink(link("/wappass"), fetcher)).toEqual({ kind: "blocked" });
    expect(await resolveBaiduLink(link("/none"), fetcher)).toEqual({ kind: "unresolved", status: 200 });
    expect(requested.every((r) => r.follow === false)).toBe(true);
    await fetcher.close();
  });
});

describe("website analysis", () => {
  const page = (html: string, status = 200, finalUrl = "https://www.a.cn/"): FetchedPage => ({
    url: finalUrl,
    finalUrl,
    status,
    headers: {},
    contentType: "text/html; charset=utf-8",
    body: Buffer.from(html),
    redirects: [],
  });
  const options = {
    config: { ...sourcesConfigSchema.parse({}).website, subpage_anchors: ["联系我们"] },
    terms: { targetTerms: ["雅诗兰黛"], typeTerms: ["批发"], cityTerms: ["广州"] },
    followSubpages: true,
    remainingPages: 2,
    riskPatterns: ["高仿|原单"],
  };
  const html = `<title>雅诗兰黛批发</title><p>联系电话：020-87654321</p><p>本店不卖高仿</p><a href="/c">联系我们</a>`;

  it("normalises rule claims, flags risk keywords with a quote and scores relevance", () => {
    const analyzed = analyzePage(page(html), options);

    expect(analyzed.verdict).toEqual({ kind: "ok" });
    expect(analyzed.domain).toBe("a.cn");
    expect(analyzed.claims).toEqual([
      { field: "phone", rawValue: "020-87654321", quote: "联系电话：020-87654321", normValue: "+862087654321", attrs: { valid: true, kind: "fixed", area_code: "020" } },
      { field: "risk_keyword", rawValue: "高仿", quote: "本店不卖高仿", normValue: null, attrs: { pattern: "高仿|原单" } },
    ]);
    expect(analyzed.subpages).toEqual(["https://a.cn/c"]);
    expect(analyzed.relevance).toBeCloseTo(0.8);
    expect(analyzed.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("does not read a time or an article about fakes as a counterfeit offer", () => {
    const shipped = "高仿|精仿|原单|A货|复刻|(?:^|[^0-9])1[:：]1(?:[^0-9]|$)";
    const risky = (text: string) => analyzePage(page(`<title>雅诗兰黛批发</title><p>${text}</p>`), { ...options, riskPatterns: [shipped] })
      .claims.filter((c) => c.field === "risk_keyword").map((c) => c.rawValue);
    expect(risky("更新时间：2025-09-24 11:16")).toEqual([]);
    expect(risky("高仿与精仿化妆品 1:1复制的“合格”背后隐藏了什么？")).toEqual([]);
    expect(risky("如何辨别高仿雅诗兰黛")).toEqual([]);
    expect(risky("高仿GuCci女装批发一手货源")).toEqual(["高仿"]);
    expect(risky("1:1 复刻 小棕瓶")).toEqual(["1:1"]);
  });

  it("strips NUL and lone surrogates that PostgreSQL would reject", () => {
    const hostile = analyzePage(page(`<title>A\u0000B\uD800</title><p>公司名称：某\u0000某贸易有限公司</p>`), options);

    expect(hostile.title).toBe("AB\uFFFD");
    expect(JSON.stringify(hostile.claims)).not.toContain("\\u0000");
    expect(hostile.text).not.toContain("\u0000");
  });

  it("keeps blocked pages as evidence without claims or sub-pages", () => {
    const blocked = analyzePage(page("<title>安全验证</title>请完成验证", 200), options);

    expect(blocked.verdict).toEqual({ kind: "blocked", reason: "CAPTCHA" });
    expect(blocked.claims).toEqual([]);
    expect(blocked.subpages).toEqual([]);
    expect(analyzePage(page(html), { ...options, followSubpages: false }).subpages).toEqual([]);
  });

  it("keeps a news page as evidence but takes no supplier facts from it", () => {
    const keywords = keywordsConfigSchema.parse({ brands: { estee_lauder: { name_cn: "雅诗兰黛", name_en: "Estee Lauder" } }, cities: {} });
    const news = analyzePage(page('<meta property="og:type" content="article">' + html, 200, "https://news.a.cn/news/2026/1.html"), { ...options, keywords });

    expect(news.kind).toMatchObject({ kind: "editorial" });
    expect(news.claims.map((c) => c.field)).toEqual(["page_kind", "risk_keyword"]);
    expect(news.subpages).toEqual([]);
    expect(news.relevance).toBe(0);
    expect(analyzePage(page(html), { ...options, keywords }).kind).toBeNull();
  });
});

describe("broad longlist admission", () => {
  const keywords = keywordsConfigSchema.parse({ brands: { b: { name_cn: "兰蔻", name_en: "Lancome" } }, cities: {} });
  const options = { config: sourcesConfigSchema.parse({}).website, keywords, candidateIntent: { brandKeys: ["b"], keywords: ["son môi"] }, terms: { targetTerms: ["兰蔻"], typeTerms: [], cityTerms: [] }, followSubpages: false, remainingPages: 0 };
  const page = (html: string): FetchedPage => ({ url: "https://supplier.cn/", finalUrl: "https://supplier.cn/", status: 200, headers: {}, contentType: "text/html; charset=utf-8", body: Buffer.from(html), redirects: [] });
  it("keeps matching business websites without a phone, address or legal name", () => {
    const result = analyzePage(page("<title>兰蔻口红批发</title>"), options);
    expect(result.claims).toContainEqual(expect.objectContaining({ field: "website", rawValue: "https://supplier.cn" }));
  });
  it("does not suppress extracted company information just because product verification is incomplete", () => {
    const result = analyzePage(page("<title>联系我们</title><p>联系电话：020-87654321</p>"), options);
    expect(result.kind).toBeNull();
    expect(result.claims.some(c => c.field === "phone")).toBe(true);
    expect(result.claims.some(c => c.field === "supplier_review")).toBe(false);
  });
  it("does not invent a website-only supplier from unrelated machinery", () => {
    const result = analyzePage(page("<title>兰蔻口红灌装机</title>"), options);
    expect(result.claims.some(c => c.field === "website")).toBe(false);
  });
});

describe("DataForSEO depth and page limits", () => {
  it.each(["standard", "live"])("clamps %s requests and explicitly enables multiple pages", async mode => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const client = new DataForSeoClient({ login: "a", password: "b", fetch: fakeFetch([{ body: envelope({ id: "x", status_code: mode === "live" ? 20000 : 20100, result: [] }) }], seen) });
    if (mode === "live") await client.live("bing", { ...params, depth: 700 });
    else await client.postTask("baidu", { ...params, depth: 700 });
    expect(JSON.parse(String(seen[0]?.init?.body))[0]).toMatchObject({ depth: mode === "live" ? 200 : 700, max_crawl_pages: mode === "live" ? 20 : 70 });
  });
});
