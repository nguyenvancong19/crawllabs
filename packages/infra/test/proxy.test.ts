import { createServer, request as httpRequest, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFetcher, type FetchError } from "../src/http/fetcher.ts";
import { proxyDisplay } from "../src/http/proxy.ts";

const loopback = (ip: string) => ip === "127.0.0.1" || ip === "::1";
let target: Server;
let proxy: Server;
let targetPort = 0;
let proxyPort = 0;
const tunnels: { target: string; auth: string | undefined }[] = [];

beforeAll(async () => {
  target = createServer((_req, res) => res.writeHead(200, { "content-type": "text/plain" }).end("qua proxy"));
  await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
  targetPort = (target.address() as AddressInfo).port;
  // Minimal HTTP proxy with Basic auth: forwards http:// requests, tunnels https:// with CONNECT.
  const authorized = (header: string | undefined) => header === `Basic ${Buffer.from("user:pa:ss").toString("base64")}`;
  proxy = createServer((req, res) => {
    const url = new URL(req.url!);
    tunnels.push({ target: url.host, auth: req.headers["proxy-authorization"] });
    if (!authorized(req.headers["proxy-authorization"])) return res.writeHead(407).end();
    const upstream = httpRequest({ host: url.hostname, port: url.port, path: url.pathname, method: req.method }, (answer) => {
      res.writeHead(answer.statusCode!, answer.headers);
      answer.pipe(res);
    });
    req.pipe(upstream);
  });
  proxy.on("connect", (req, socket) => {
    tunnels.push({ target: req.url!, auth: req.headers["proxy-authorization"] });
    if (!authorized(req.headers["proxy-authorization"])) {
      socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n");
      return;
    }
    const [host, port] = req.url!.split(":");
    const upstream = connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.pipe(socket).pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  proxyPort = (proxy.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise((resolve) => target.close(resolve));
  await new Promise((resolve) => proxy.close(resolve));
});

describe("fetching through an approved proxy", () => {
  it("tunnels the request through the proxy with its credentials", async () => {
    const fetcher = createFetcher({ allowAddress: loopback, allowedPorts: [targetPort], timeoutMs: 2_000, proxy: { scheme: "http", host: "127.0.0.1", port: proxyPort, username: "user", password: "pa:ss" } });
    const page = await fetcher.fetch(`http://127.0.0.1:${targetPort}/`);
    expect(page.status).toBe(200);
    expect(Buffer.from(page.body).toString()).toBe("qua proxy");
    expect(tunnels.at(-1)).toMatchObject({ target: `127.0.0.1:${targetPort}` });
    await fetcher.close();
  });

  it("still refuses private targets before handing them to the proxy", async () => {
    const before = tunnels.length;
    const fetcher = createFetcher({ allowedPorts: [targetPort], timeoutMs: 2_000, proxy: { scheme: "http", host: "127.0.0.1", port: proxyPort, username: "user", password: "pa:ss" } });
    await expect(fetcher.fetch(`http://127.0.0.1:${targetPort}/`)).rejects.toMatchObject({ code: "BLOCKED_DESTINATION" } satisfies Partial<FetchError>);
    expect(tunnels.length).toBe(before);
    await fetcher.close();
  });

  it("never shows the password", () => {
    expect(proxyDisplay({ scheme: "http", host: "gz.proxy.cn", port: 8080, username: "user" })).toBe("http://user:***@gz.proxy.cn:8080");
  });
});

describe("pasted proxy lines", () => {
  it("reads both formats and reports the lines it cannot use", async () => {
    const { parseProxyLines } = await import("../src/http/proxy.ts");
    const { proxies, errors } = parseProxyLines([
      "http://user:p%40ss@gz.proxy.cn:8080",
      "# ghi chú",
      "",
      "hk.proxy.net:3128:bob:secret",
      "socks5://10.0.0.5:1080",
      "ftp://x:21",
      "host-without-port",
      "socks5://u:p@s.proxy:1080",
      "bad host:80",
    ].join("\n"));
    expect(proxies).toEqual([
      { line: 1, scheme: "http", host: "gz.proxy.cn", port: 8080, username: "user", password: "p@ss" },
      { line: 4, scheme: "http", host: "hk.proxy.net", port: 3128, username: "bob", password: "secret" },
      { line: 5, scheme: "socks5", host: "10.0.0.5", port: 1080, username: null, password: null },
    ]);
    expect(errors.map((e) => e.line)).toEqual([6, 7, 8, 9]);
  });
});

describe("proxy address", () => {
  it("must be public, so a proxy test cannot probe the server's own network", async () => {
    const { assertPublicProxy } = await import("../src/http/proxy.ts");
    await expect(assertPublicProxy({ host: "127.0.0.1" })).rejects.toThrow(/không phải địa chỉ công khai/);
    await expect(assertPublicProxy({ host: "10.0.0.5" })).rejects.toThrow(/không phải địa chỉ công khai/);
    await expect(assertPublicProxy({ host: "8.8.8.8" })).resolves.toBeUndefined();
  });
});

