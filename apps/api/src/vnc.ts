/**
 * VNC gateway (SAD 08 §8.5, plan v2 Bước 9): `GET /vnc/<host>/<profile>?token=` upgrades to a
 * WebSocket that the API pipes to the host agent's bridge for that profile. People are authorised
 * here (one-use token bound to their claimed task and profile); the agent only trusts the API's
 * host token. Browsers never reach the agent directly.
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import { consumeVncToken, getProfile, getUser, peekVncToken, stillClaimedBy, type VncGrant } from "@sourcinghub/db";
import { hostClient } from "@sourcinghub/infra";
import type { FastifyInstance } from "fastify";
import { WebSocket, WebSocketServer } from "ws";

import { hasRole } from "./auth/authorize.ts";
import { sha256Hex } from "./auth/tokens.ts";
import type { AppContext } from "./context.ts";

/** An open screen is re-validated this often and never lives longer than its task. */
const RECHECK_MS = 60_000;
const MAX_SCREEN_MS = 4 * 3_600_000;
const PATH = /^\/vnc\/([a-z0-9-]{1,32})\/(\d{1,12})$/;
const STATUS_TEXT: Readonly<Record<number, string>> = { 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 502: "Bad Gateway", 503: "Service Unavailable" };

/** Open screens per profile, so resolving or releasing a task can close them. */
const openScreens = new Map<number, Set<WebSocket>>();

export function closeScreens(profileId: number): void {
  for (const ws of openScreens.get(profileId) ?? []) ws.close(1000, "task closed");
}

function reject(socket: Duplex, status: number): void {
  socket.end(`HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? "Error"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

type Frame = { readonly data: WebSocket.RawData; readonly binary: boolean };

function pipe(ctx: AppContext, client: WebSocket, upstream: WebSocket, profileId: number, grant: VncGrant, early: Frame[]): void {
  const screens = openScreens.get(profileId) ?? new Set<WebSocket>();
  // Expiry, a release + re-claim or a deactivated account (possibly decided by the worker or
  // another API instance) all end the screen: re-check the claim periodically.
  const deadline = Math.min(grant.expiresAt?.getTime() ?? Infinity, Date.now() + MAX_SCREEN_MS);
  const lifetime = setTimeout(() => client.close(1000, "task expired"), Math.max(0, deadline - Date.now()));
  const recheck = setInterval(() => {
    stillClaimedBy(ctx.db, grant.taskId, grant.userId).then(
      (ok) => ok || client.close(1000, "task no longer yours"),
      () => client.close(1011, "access check failed"),
    );
  }, RECHECK_MS);
  screens.add(client);
  openScreens.set(profileId, screens);
  client.on("message", (data, binary) => upstream.readyState === WebSocket.OPEN && upstream.send(data, { binary }));
  // The VNC server greets first (RFB version) — possibly before the client socket existed.
  upstream.removeAllListeners("message");
  for (const frame of early.splice(0)) client.send(frame.data, { binary: frame.binary });
  upstream.on("message", (data, binary) => client.readyState === WebSocket.OPEN && client.send(data, { binary }));
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(lifetime);
    clearInterval(recheck);
    screens.delete(client);
    if (screens.size === 0) openScreens.delete(profileId);
    upstream.terminate();
    if (client.readyState !== WebSocket.CLOSED) client.close();
  };
  client.on("close", close);
  client.on("error", close);
  upstream.on("close", close);
  upstream.on("error", close);
}

async function authorise(ctx: AppContext, request: IncomingMessage): Promise<{ status: number } | { profileId: number; hostId: string; tokenHash: string; grant: VncGrant }> {
  const url = new URL(request.url ?? "/", "http://localhost");
  const match = PATH.exec(url.pathname);
  if (!match) return { status: 404 };
  // A cross-site page must not open someone's screen with a leaked token (CSWSH).
  const origin = request.headers.origin;
  if (origin && origin !== new URL(ctx.settings.PUBLIC_BASE_URL).origin) return { status: 403 };
  const token = url.searchParams.get("token");
  if (!token) return { status: 401 };
  const profileId = Number(match[2]);
  const profile = await getProfile(ctx.db, profileId);
  if (!profile || profile.hostId !== match[1]) return { status: 404 };
  const tokenHash = sha256Hex(token);
  const grant = await peekVncToken(ctx.db, profileId, tokenHash);
  const user = grant ? await getUser(ctx.db, grant.userId) : null;
  if (!grant || !user?.isActive || !hasRole(user, "admin")) return { status: 401 };
  return { profileId, hostId: profile.hostId, tokenHash, grant };
}

async function handle(ctx: AppContext, wss: WebSocketServer, request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
  const access = await authorise(ctx, request);
  if ("status" in access) return reject(socket, access.status);
  if (!ctx.secrets) return reject(socket, 503);
  const target = (await hostClient(ctx.db, ctx.secrets, access.hostId)).socket("vnc", access.profileId);
  const upstream = new WebSocket(target.url, { headers: target.headers, perMessageDeflate: false, handshakeTimeout: 10_000 });
  upstream.once("unexpected-response", () => reject(socket, 502));
  upstream.once("error", () => reject(socket, 502));
  const early: Frame[] = [];
  upstream.on("message", (data, binary) => early.push({ data, binary }));
  upstream.once("open", () => {
    upstream.removeAllListeners("error");
    // Spent only once the browser is reachable (a failed connect keeps the token), and atomically,
    // so two connections racing with one token get one screen.
    consumeVncToken(ctx.db, access.profileId, access.tokenHash).then(
      (userId) => {
        if (userId !== access.grant.userId) {
          upstream.terminate();
          return reject(socket, 401);
        }
        wss.handleUpgrade(request, socket, head, (client) => pipe(ctx, client, upstream, access.profileId, access.grant, early));
      },
      () => {
        upstream.terminate();
        reject(socket, 502);
      },
    );
  });
}

export function attachVncGateway(app: FastifyInstance, ctx: AppContext): void {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 4 * 1024 * 1024 });
  app.server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!(request.url ?? "").startsWith("/vnc/")) return reject(socket, 404);
    handle(ctx, wss, request, socket, head).catch((error: unknown) => {
      app.log.warn({ err: error }, "VNC gateway failed");
      reject(socket, 502);
    });
  });
  // A task expired (decided by the worker) or resolved elsewhere: close its screens right away.
  const unsubscribe = ctx.events.subscribe((event) => {
    if (event.type !== "human_task.expired" && event.type !== "human_task.resolved" && event.type !== "human_task.released") return;
    const profileId = (event.data as { browser_profile_id?: number | null }).browser_profile_id;
    if (typeof profileId === "number") closeScreens(profileId);
  });
  app.addHook("onClose", async () => {
    unsubscribe();
    for (const profileId of [...openScreens.keys()]) closeScreens(profileId);
    wss.close();
  });
}
