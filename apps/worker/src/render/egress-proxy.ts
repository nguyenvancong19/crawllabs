/**
 * Filtering egress proxy for the screenshot browser. Chromium resolves DNS and follows redirects on
 * its own, so request interception cannot enforce the SSRF policy (redirect hops, WebSockets and DNS
 * rebinding slip past it). Instead every connection the browser makes goes through this proxy, which
 * applies the crawler policy (public address, web port) and connects to the exact address it checked.
 *
 * Plain HTTP requests are forwarded; HTTPS and WebSockets arrive as CONNECT tunnels. Requests need the
 * per-process Basic credentials, so other hosts on the network cannot use the proxy.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";

import { DEFAULT_ALLOWED_PORTS, isPublicAddress, resolveAllowed, type AddressPolicy } from "@sourcinghub/infra";

const IDLE_TIMEOUT_MS = 30_000;
const HOP_BY_HOP = new Set(["proxy-authorization", "proxy-connection", "connection", "keep-alive", "te", "trailer", "transfer-encoding", "upgrade"]);

export interface EgressProxyOptions {
  readonly allowAddress?: AddressPolicy;
  readonly allowedPorts?: readonly number[];
  /** Interface to bind; `0.0.0.0` when a remote browser pool must reach it. */
  readonly host?: string;
  readonly port?: number;
}

export interface EgressProxy {
  /** Proxy settings for `browser.newContext({ proxy })`; `server` uses `advertisedHost` when given. */
  settings(advertisedHost?: string): { server: string; username: string; password: string; bypass: string };
  readonly port: number;
  /** Destinations refused since start (for logs and tests). */
  readonly refused: readonly string[];
  close(): Promise<void>;
}

export async function startEgressProxy(options: EgressProxyOptions = {}): Promise<EgressProxy> {
  const allow = options.allowAddress ?? isPublicAddress;
  const ports = new Set(options.allowedPorts ?? DEFAULT_ALLOWED_PORTS);
  const username = "render";
  const password = randomBytes(24).toString("base64url");
  const expected = Buffer.from(`Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`);
  const refused: string[] = [];

  const authorized = (req: IncomingMessage) => {
    const given = Buffer.from(req.headers["proxy-authorization"] ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  };

  /** The checked address to connect to, or null when the destination is not allowed. */
  async function destination(host: string, port: number): Promise<string | null> {
    if (!ports.has(port)) {
      refused.push(`${host}:${port}`);
      return null;
    }
    try {
      const [first] = await resolveAllowed(host, allow);
      return first!.address;
    } catch {
      refused.push(`${host}:${port}`);
      return null;
    }
  }

  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (!authorized(req)) return res.writeHead(407, { "proxy-authenticate": 'Basic realm="render"' }).end();
    const target = URL.parse(req.url ?? "");
    if (!target || target.protocol !== "http:") return res.writeHead(400).end();
    const port = Number(target.port || 80);
    const address = await destination(target.hostname, port);
    if (!address) return res.writeHead(403).end();
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !HOP_BY_HOP.has(name)));
    const upstream = httpRequest(
      { host: address, port, method: req.method, path: `${target.pathname}${target.search}`, headers: { ...headers, host: target.host }, timeout: IDLE_TIMEOUT_MS },
      (reply) => {
        res.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(res);
      },
    );
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(upstream);
  });

  server.on("connect", async (req: IncomingMessage, client: Socket, head: Buffer) => {
    client.on("error", () => client.destroy());
    if (!authorized(req)) return client.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"render\"\r\n\r\n");
    const match = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? "");
    const address = match ? await destination(match[1]!, Number(match[2])) : null;
    if (!match || !address) return client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const upstream = connect({ host: address, port: Number(match[2]) }, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.setTimeout(IDLE_TIMEOUT_MS, () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, options.host ?? "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    port,
    refused,
    // `<-loopback>` removes Chromium's implicit "never proxy localhost" rule: loopback must be checked too.
    settings: (advertisedHost) => ({ server: `http://${advertisedHost ?? "127.0.0.1"}:${port}`, username, password, bypass: "<-loopback>" }),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
