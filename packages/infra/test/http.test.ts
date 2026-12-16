import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";
import { gzipSync } from "node:zlib";

import iconv from "iconv-lite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { decodeBody } from "../src/http/charset.ts";
import { classifyFetchError, classifyResponse, retryAfterSeconds } from "../src/http/classify.ts";
import { createFetcher, FetchError } from "../src/http/fetcher.ts";
import { RobotsCache } from "../src/http/robots.ts";
import { crawlerAddressPolicy, isPublicAddress, resolveAllowed } from "../src/http/ssrf.ts";

type Route = (req: IncomingMessage, res: ServerResponse) => void;

const routes: Record<string, Route> = {
  "/ok": (_req, res) => res.end("<title>Hi</title>hello"),
  "/redirect-1": (_req, res) => res.writeHead(302, { location: "/redirect-2" }).end(),
  "/redirect-2": (_req, res) => res.writeHead(301, { location: "ok" }).end(),
  "/loop": (_req, res) => res.writeHead(302, { location: "/loop" }).end(),
  "/see-other": (req, res) => res.writeHead(303, { location: `/method?was=${req.method}` }).end(),
  "/method": (req, res) => res.end(req.method),
  "/to-private": (_req, res) => res.writeHead(302, { location: "http://10.1.2.3/secret" }).end(),
  "/to-file": (_req, res) => res.writeHead(302, { location: "file:///etc/passwd" }).end(),
  "/big": (_req, res) => {
    res.writeHead(200);
    for (let i = 0; i < 40; i++) res.write(Buffer.alloc(1024, 97));
    res.end();
  },
  "/gzip": (_req, res) => res.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync("compressed text")),
  "/bomb": (_req, res) => res.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync(Buffer.alloc(200_000, 0))),
  "/slow": (_req, res) => setTimeout(() => res.end("late"), 1_000),
  "/gbk": (_req, res) =>
    res.writeHead(200, { "content-type": "text/html" }).end(iconv.encode('<meta charset="gb2312"><p>联系电话：020-87654321</p>', "gbk")),
  "/robots.txt": (_req, res) => res.end("User-agent: *\nDisallow: /private\nCrawl-delay: 3\n"),
  "/echo": (req, res) => res.end(JSON.stringify(req.headers)),
};

let server: Server;
let base: string;
let port: number;
const loopback = (ip: string) => ip === "127.0.0.1" || ip === "::1";

beforeAll(async () => {
  server = createServer((req, res) => (routes[new URL(req.url!, "http://x").pathname] ?? ((_q, r) => r.writeHead(404).end()))(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe("SSRF guard", () => {
  it.each([
    ["8.8.8.8", true],
    ["2001:4860:4860::8888", true],
    ["127.0.0.1", false],
    ["10.0.0.1", false],
    ["172.17.0.2", false],
    ["192.168.1.1", false],
    ["100.64.0.1", false],
    ["169.254.169.254", false],
    ["0.0.0.0", false],
    ["::1", false],
    ["fd00::1", false],
    ["fe80::1", false],
    ["::ffff:8.8.8.8", false],
    ["64:ff9b::808:808", false],
    ["2002:808:808::", false],
    ["::127.0.0.1", false],
    ["::ffff:0:7f00:1", false],
    ["64:ff9b:1::1", false],
    ["2001::1", false],
    ["fec0::1", false],
    ["3fff::1", false],
    ["192.88.99.1", false],
    ["not-an-ip", false],
  ])("%s public=%s", (ip, expected) => {
    expect(isPublicAddress(ip)).toBe(expected);
  });

  it("rejects names that resolve to private addresses and private literals", async () => {
    await expect(resolveAllowed("localhost")).rejects.toThrow(/not a public address/);
    await expect(resolveAllowed("[::1]")).rejects.toThrow(/not a public address/);
  });

  it("blocks loopback and non-web ports with the default policy", async () => {
    const fetcher = createFetcher({ allowedPorts: [port] });
    await expect(fetcher.fetch(`${base}/ok`)).rejects.toMatchObject({ code: "BLOCKED_DESTINATION" });
    await fetcher.close();

    const defaults = createFetcher();
    await expect(defaults.fetch("http://example.com:22/")).rejects.toMatchObject({ code: "BLOCKED_DESTINATION", message: "Port 22 is not allowed" });
    await defaults.close();
  });

  it("refuses this machine's own interface addresses", () => {
    const own = Object.values(networkInterfaces()).flat().find((entry) => entry && isPublicAddress(entry.address));
    const policy = crawlerAddressPolicy(["8.8.4.4"]);

    expect(policy("8.8.8.8")).toBe(true);
    expect(policy("8.8.4.4")).toBe(false);
    if (own) expect(policy(own.address)).toBe(false);
  });
});

describe("fetcher", () => {
  let fetcher: ReturnType<typeof createFetcher>;
  beforeAll(() => {
    fetcher = createFetcher({ allowAddress: loopback, allowedPorts: [port], maxBytes: 32 * 1024, timeoutMs: 500 });
  });
  afterAll(() => fetcher.close());

  it("never forwards credentials or a forged Host, and drops caller headers across origins", async () => {
    const page = await fetcher.fetch(`${base}/echo`, { headers: { authorization: "Bearer x", host: "evil.internal", "x-note": "kept" } });
    const echoed = JSON.parse(Buffer.from(page.body).toString()) as Record<string, string>;

    expect(echoed.authorization).toBeUndefined();
    expect(echoed.host).toBe(`127.0.0.1:${port}`);
    expect(echoed["x-note"]).toBe("kept");
  });

  it("follows relative redirects and reports the chain", async () => {
    const page = await fetcher.fetch(`${base}/redirect-1`);

    expect(page.status).toBe(200);
    expect(page.finalUrl).toBe(`${base}/ok`);
    expect(page.redirects).toEqual([`${base}/redirect-2`, `${base}/ok`]);
    expect(Buffer.from(page.body).toString()).toContain("hello");
  });

  it("returns the first redirect unfollowed on request", async () => {
    const page = await fetcher.fetch(`${base}/redirect-1`, { followRedirects: false });

    expect(page).toMatchObject({ status: 302, finalUrl: `${base}/redirect-1`, redirects: [] });
    expect(page.headers.location).toBe("/redirect-2");
  });

  it("switches a HEAD to GET after 303", async () => {
    const page = await fetcher.fetch(`${base}/see-other`, { method: "HEAD" });
    expect(page.finalUrl).toBe(`${base}/method?was=HEAD`);
    expect(Buffer.from(page.body).toString()).toBe("GET");
  });

  it.each([
    ["/loop", "TOO_MANY_REDIRECTS"],
    ["/to-private", "BLOCKED_DESTINATION"],
    ["/to-file", "BAD_URL"],
    ["/big", "BODY_TOO_LARGE"],
    ["/bomb", "BODY_TOO_LARGE"],
    ["/slow", "TIMEOUT"],
  ])("%s fails with %s", async (path, code) => {
    const error = await fetcher.fetch(`${base}${path}`).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(FetchError);
    expect((error as FetchError).code).toBe(code);
  });

  it("rejects non-http schemes and credentials", async () => {
    await expect(fetcher.fetch("ftp://example.com/")).rejects.toMatchObject({ code: "BAD_URL" });
    await expect(fetcher.fetch("http://user:pw@example.com/")).rejects.toMatchObject({ code: "BAD_URL" });
  });

  it("decompresses and decodes GBK pages", async () => {
    expect(Buffer.from((await fetcher.fetch(`${base}/gzip`)).body).toString()).toBe("compressed text");

    const gbk = await fetcher.fetch(`${base}/gbk`);
    expect(decodeBody(gbk.body, gbk.contentType)).toEqual({
      charset: "gb18030",
      text: '<meta charset="gb2312"><p>联系电话：020-87654321</p>',
    });
  });
});

describe("charset detection", () => {
  it("prefers the header, then BOM, then meta, then detection", () => {
    const utf8 = Buffer.from("<p>批发</p>");

    expect(decodeBody(utf8, "text/html; charset=UTF-8").charset).toBe("utf-8");
    expect(decodeBody(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8]), null).charset).toBe("utf-8");
    expect(decodeBody(iconv.encode("雅诗兰黛官方授权一级代理批发".repeat(20), "gbk"), null).text).toContain("雅诗兰黛");
    expect(decodeBody(utf8, "text/html; charset=bogus-charset").text).toBe("<p>批发</p>");
    expect(decodeBody(utf8, "text/html; charset=hex").text).toBe("<p>批发</p>");
  });
});

describe("classification", () => {
  const page = (status: number, finalUrl = "https://a.cn/", headers: Record<string, string> = {}) => ({ status, finalUrl, headers });

  it.each([
    [page(200), "<title>公司简介</title>", { kind: "ok" }],
    [page(200), "<title>安全验证</title><div>请完成验证</div>", { kind: "blocked", reason: "CAPTCHA" }],
    [page(200, "https://login.1688.com/x"), "", { kind: "blocked", reason: "LOGIN_REQUIRED" }],
    [page(403), "Forbidden", { kind: "blocked", reason: "HTTP_4XX" }],
    [page(403), "<title>Just a moment...</title>", { kind: "blocked", reason: "CAPTCHA" }],
    [page(404), "", { kind: "dead", reason: "HTTP_4XX" }],
    [page(429, undefined, { "retry-after": "30" }), "", { kind: "retry", reason: "RATE_LIMITED", retryAfterS: 30 }],
    [page(503), "", { kind: "retry", reason: "HTTP_5XX", retryAfterS: null }],
  ])("status %#", (p, text, expected) => {
    expect(classifyResponse(p, text)).toEqual(expected);
  });

  it("does not flag long legitimate pages that merely mention captcha in the body", () => {
    const text = `<title>广州某某贸易有限公司</title>${"产品介绍".repeat(1_000)}<input placeholder="验证码">captcha`;

    expect(classifyResponse(page(200), text)).toEqual({ kind: "ok" });
  });

  it("maps fetch errors", () => {
    const verdict = (code: ConstructorParameters<typeof FetchError>[0]) => classifyFetchError(new FetchError(code, "x", "u"));

    expect(verdict("TIMEOUT")).toMatchObject({ kind: "retry", reason: "TIMEOUT" });
    expect(verdict("DNS")).toEqual({ kind: "dead", reason: "DNS" });
    expect(verdict("DNS_TEMPORARY")).toMatchObject({ kind: "retry", reason: "DNS" });
    expect(verdict("TLS")).toEqual({ kind: "dead", reason: "TLS" });
    expect(verdict("BLOCKED_DESTINATION")).toEqual({ kind: "dead", reason: "BLOCKED_DESTINATION" });
  });

  it("parses Retry-After dates", () => {
    const now = new Date("2026-10-11T00:00:00Z");
    expect(retryAfterSeconds("Sun, 11 Oct 2026 00:01:00 GMT", now)).toBe(60);
    expect(retryAfterSeconds("soon", now)).toBeNull();
  });
});

describe("robots.txt", () => {
  it("applies rules and crawl-delay, and fails closed while robots.txt is unreachable", async () => {
    const fetcher = createFetcher({ allowAddress: loopback, allowedPorts: [port, 1] });
    const robots = new RobotsCache(fetcher, "SourcingBot");

    expect(await robots.decide(`${base}/ok`)).toEqual({ allowed: true, crawlDelayS: 3, reason: null });
    expect(await robots.decide(`${base}/private/x`)).toMatchObject({ allowed: false, reason: "rules" });
    expect(await robots.decide("http://127.0.0.1:1/x")).toMatchObject({ allowed: false, reason: "unavailable" });
    await fetcher.close();
  });
});
