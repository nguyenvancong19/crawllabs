/**
 * Agent HTTP API (plan v2 §5.6), reachable only on the internal network. Every route but /healthz
 * needs `Authorization: Bearer <host token>`. WebSocket upgrades bridge to a profile's VNC
 * (x11vnc on loopback) or CDP; the API authorises people, the agent only trusts the API.
 */
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";

import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

import { read1688 } from "./alibaba1688.ts";
import { checkSession, cookieSummary, openForPerson } from "./browser-ops.ts";
import { AgentError, type SessionManager } from "./sessions.ts";
import type { AgentSettings } from "./settings.ts";

const startBody = z.object({
  display_no: z.int().min(1).max(200),
  locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/).default("zh-CN"),
  timezone: z.string().regex(/^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/).default("Asia/Shanghai"),
  window_size: z.string().regex(/^\d{3,4}x\d{3,4}$/).default("1280x800"),
  start_url: z.url({ protocol: /^https?$/ }).nullish(),
});
const checkBody = z.object({
  url: z.url({ protocol: /^https$/ }),
  login_url_patterns: z.array(z.string()).default([]),
  captcha_url_patterns: z.array(z.string()).default([]),
  captcha_selectors: z.array(z.string()).default([]),
});
const openBody = z.object({ url: z.url({ protocol: /^https?$/ }) });
const profileParam = z.object({ id: z.coerce.number().int().positive() });

export function tokenMatches(expected: string, header: string | undefined): boolean {
  const given = Buffer.from(header?.startsWith("Bearer ") ? header.slice(7) : "");
  const want = Buffer.from(expected);
  return given.length === want.length && timingSafeEqual(given, want);
}

const authorised = (settings: AgentSettings, header: string | undefined) =>
  tokenMatches(settings.BROWSER_HOST_TOKEN, header) || (!!settings.BROWSER_HOST_TOKEN_PREVIOUS && tokenMatches(settings.BROWSER_HOST_TOKEN_PREVIOUS, header));

function sessionInfo(session: { profileId: number; displayNo: number; startedAt: Date }) {
  return { profile_id: session.profileId, display_no: session.displayNo, started_at: session.startedAt.toISOString(), running: true };
}

/** Pipes a WebSocket to a TCP port (VNC: the noVNC client speaks RFB over binary frames). */
function bridgeTcp(ws: WebSocket, port: number): void {
  const socket = connect({ host: "127.0.0.1", port });
  socket.on("data", (chunk) => ws.readyState === WebSocket.OPEN && ws.send(chunk));
  ws.on("message", (data) => socket.write(data as Buffer));
  const close = () => {
    socket.destroy();
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
  };
  socket.on("error", close);
  socket.on("close", close);
  ws.on("close", close);
  ws.on("error", close);
}

/** Pipes a WebSocket to Chromium's browser CDP endpoint. */
function bridgeWs(client: WebSocket, target: string): void {
  const upstream = new WebSocket(target, { perMessageDeflate: false });
  const pending: (Buffer | string)[] = [];
  client.on("message", (data, binary) => {
    const payload = binary ? (data as Buffer) : data.toString();
    if (upstream.readyState === WebSocket.OPEN) upstream.send(payload);
    else if (pending.length < 1_000) pending.push(payload);
    else client.close(1013, "upstream not ready");
  });
  upstream.on("open", () => pending.splice(0).forEach((m) => upstream.send(m)));
  upstream.on("message", (data, binary) => client.readyState === WebSocket.OPEN && client.send(binary ? data : data.toString()));
  const close = () => {
    upstream.terminate();
    client.terminate();
  };
  upstream.on("close", close);
  upstream.on("error", close);
  client.on("close", close);
  client.on("error", close);
}

export async function buildAgent(settings: AgentSettings, sessions: SessionManager): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4 * 1024 * 1024 });

  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    const status = error instanceof AgentError ? error.status : error instanceof z.ZodError ? 422 : (error.statusCode ?? 500);
    return reply.code(status).send({ error: error instanceof z.ZodError ? z.prettifyError(error) : error.message });
  });
  app.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.url === "/healthz") return;
    if (!authorised(settings, request.headers.authorization)) return reply.code(401).send({ error: "unauthorized" });
  });

  const running = (id: number) => {
    const session = sessions.get(id);
    if (!session) throw new AgentError(409, "Profile chưa chạy");
    return session;
  };

  app.get("/healthz", async () => ({ status: "ok", host_id: settings.HOST_ID, version: settings.VERSION }));
  app.get("/status", async () => ({
    host_id: settings.HOST_ID,
    version: settings.VERSION,
    capacity: settings.CAPACITY,
    profiles: sessions.list().map(sessionInfo),
  }));
  app.post("/profiles/:id/start", async (request) => {
    const { id } = profileParam.parse(request.params);
    const body = startBody.parse(request.body ?? {});
    const session = await sessions.start(id, { displayNo: body.display_no, locale: body.locale, timezone: body.timezone, windowSize: body.window_size, startUrl: body.start_url ?? null });
    return sessionInfo(session);
  });
  app.post("/profiles/:id/stop", async (request) => ({ stopped: await sessions.stop(profileParam.parse(request.params).id) }));
  app.get("/profiles/:id/status", async (request) => {
    const session = sessions.get(profileParam.parse(request.params).id);
    return session ? sessionInfo(session) : { running: false };
  });
  app.post("/profiles/:id/check-session", async (request) => {
    const body = checkBody.parse(request.body ?? {});
    const result = await checkSession(running(profileParam.parse(request.params).id), {
      url: body.url,
      loginUrlPatterns: body.login_url_patterns,
      captchaUrlPatterns: body.captcha_url_patterns,
      captchaSelectors: body.captcha_selectors,
    });
    return { logged_in: result.loggedIn, captcha: result.captcha, final_url: result.finalUrl, note: result.note };
  });
  app.post("/profiles/:id/1688/read", async (request) => {
    const body = checkBody.extend({ company_search: z.object({
      keyword: z.string().trim().min(1).max(1000), page: z.int().min(1).max(50),
      identity: z.object({ brands: z.array(z.array(z.string().min(1).max(200)).max(32)).max(10), products: z.array(z.array(z.string().min(1).max(200)).max(32)).max(20), modifiers: z.array(z.string().max(200)).max(100) }).optional(),
    }).optional() }).parse(request.body);
    return read1688(running(profileParam.parse(request.params).id), body);
  });
  app.post("/profiles/:id/open", async (request) => {
    await openForPerson(running(profileParam.parse(request.params).id), openBody.parse(request.body).url);
    return { opened: true };
  });
  app.get("/profiles/:id/cookies/summary", async (request) => cookieSummary(running(profileParam.parse(request.params).id)));

  // WebSocket bridges: /vnc/:id → x11vnc, /cdp/:id → Chromium (for 1688 workers, plan Bước 8).
  app.server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    // Token first: without it nothing tells whether a profile is running.
    if (!authorised(settings, request.headers.authorization)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    const match = /^\/(vnc|cdp)\/(\d+)$/.exec((request.url ?? "").split("?", 1)[0]!);
    const session = match ? sessions.get(Number(match[2])) : undefined;
    if (!match || !session) {
      socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => (match[1] === "vnc" ? bridgeTcp(ws, session.vncPort) : bridgeWs(ws, session.browserWsUrl)));
  });
  app.addHook("onClose", async () => {
    wss.close();
    await sessions.stopAll();
  });
  return app;
}
