import { sql } from "kysely";
/** Login/refresh/logout, users and API keys (SAD 08 §8.2). */
import { emailVerified } from "../auth/email-verification.ts";
import { randomUUID } from "node:crypto";

import type { ApiKeyCreate, ApiKeyCreated, ApiKeyOut, LoginRequest, TokenResponse, UserCreate, UserOut, UserPatch } from "@sourcinghub/contracts";
import {
  consumeRefreshToken,
  countAdmins,
  createApiKey,
  createUser,
  findUserForLogin,
  getUser,
  insertRefreshToken,
  listApiKeys,
  listUsers,
  revokeApiKey,
  revokeRefreshTokenByHash,
  revokeUserTokens,
  updateUser,
  type ApiKeyRecord,
  type Executor,
  type UserRecord,
} from "@sourcinghub/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";

import { API_KEY_SCOPES, currentUser } from "../auth/authorize.ts";
import { checkPassword, clientKey, hashPassword, opaqueToken, sha256Hex } from "../auth/tokens.ts";
import type { AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { secureCookies } from "../settings.ts";
import { iso, isoOrNull } from "./format.ts";

const COOKIE = "sourcinghub_refresh";
const COOKIE_PATH = "/api/v1/auth";
const DAY_S = 86_400;

export const userOut = (user: UserRecord): z.infer<typeof UserOut> => ({
  id: user.id,
  email: user.email,
  role: user.role,
  is_active: user.isActive,
  created_at: iso(user.createdAt),
});

const keyOut = (key: ApiKeyRecord): z.infer<typeof ApiKeyOut> => ({
  id: key.id,
  label: key.label,
  scopes: [...key.scopes],
  expires_at: isoOrNull(key.expiresAt),
  last_used_at: isoOrNull(key.lastUsedAt),
  revoked_at: isoOrNull(key.revokedAt),
  created_at: iso(key.createdAt),
});

function readCookie(request: FastifyRequest, name: string): string | null {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key !== name) continue;
    try {
      return decodeURIComponent(value.join("="));
    } catch {
      return null;
    }
  }
  return null;
}

function setRefreshCookie(ctx: AppContext, reply: FastifyReply, token: string | null): void {
  const maxAge = token ? ctx.settings.REFRESH_TOKEN_TTL_DAYS * DAY_S : 0;
  const parts = [`${COOKIE}=${token ?? ""}`, `Path=${COOKIE_PATH}`, `Max-Age=${maxAge}`, "HttpOnly", "SameSite=Strict"];
  if (secureCookies(ctx.settings)) parts.push("Secure");
  reply.header("set-cookie", parts.join("; "));
}

/** New access token + a refresh token in the given family (rotation keeps the family). */
async function issueSession(ctx: AppContext, db: Executor, reply: FastifyReply, user: UserRecord, familyId: string): Promise<z.infer<typeof TokenResponse>> {
  const refresh = opaqueToken();
  await insertRefreshToken(db, {
    userId: user.id,
    familyId,
    tokenHash: sha256Hex(refresh),
    expiresAt: new Date(Date.now() + ctx.settings.REFRESH_TOKEN_TTL_DAYS * DAY_S * 1_000),
  });
  setRefreshCookie(ctx, reply, refresh);
  return { access_token: await ctx.tokens.sign(user), token_type: "bearer", expires_in: ctx.tokens.ttlS, user: userOut(user) };
}

const unauthenticated = () => new ApiError(401, "Phiên đăng nhập không hợp lệ hoặc đã hết hạn.", "UNAUTHENTICATED");

export function accountHandlers(ctx: AppContext): Handlers {
  return {
    login: async (request, reply) => {
      const body = request.body as z.infer<typeof LoginRequest>;
      const wait = Math.max(ctx.loginLimiter.take(clientKey(request.ip)), ctx.emailLimiter.take(body.email.toLowerCase()));
      if (wait > 0) {
        reply.header("retry-after", String(wait));
        throw new ApiError(429, `Đăng nhập quá nhiều lần, thử lại sau ${wait} giây.`, "RATE_LIMITED");
      }
      const found = await findUserForLogin(ctx.db, body.email);
      const ok = await checkPassword(found?.passwordHash ?? null, body.password);
      if (!found || !ok || !found.isActive) throw new ApiError(401, "Email hoặc mật khẩu không đúng.", "INVALID_CREDENTIALS");
      if (!(await emailVerified(ctx, found.id))) throw new ApiError(403, "Vui lòng xác minh email trước khi đăng nhập.", "EMAIL_NOT_VERIFIED");
      return issueSession(ctx, ctx.db, reply, found, randomUUID());
    },

    refresh_token: async (request, reply) => {
      const wait = ctx.refreshLimiter.take(clientKey(request.ip));
      if (wait > 0) {
        reply.header("retry-after", String(wait));
        throw new ApiError(429, "Quá nhiều yêu cầu làm mới phiên.", "RATE_LIMITED");
      }
      const token = readCookie(request, COOKIE);
      if (!token) throw unauthenticated();
      // The transaction always commits: a detected reuse must keep its family revocation.
      const result = await ctx.db.transaction().execute(async (tx) => {
        const outcome = await consumeRefreshToken(tx, sha256Hex(token));
        if (outcome.kind !== "ok") return { outcome };
        const user = await getUser(tx, outcome.userId);
        if (!user?.isActive || !(await emailVerified(ctx, user.id))) return { outcome: { kind: "invalid" as const } };
        return { session: await issueSession(ctx, tx, reply, user, outcome.familyId) };
      });
      if ("session" in result) return result.session;
      setRefreshCookie(ctx, reply, null);
      if (result.outcome.kind === "reused") request.log.warn({ familyId: result.outcome.familyId }, "refresh token reuse: family revoked");
      throw unauthenticated();
    },

    logout: async (request, reply) => {
      const token = readCookie(request, COOKIE);
      if (token) await revokeRefreshTokenByHash(ctx.db, sha256Hex(token));
      setRefreshCookie(ctx, reply, null);
    },

    get_me: async (request) => userOut(currentUser(request)),

    list_users: async () => {
      const users = await listUsers(ctx.db);
      const stats = await sql<{ id: string; verified: boolean; counts: Record<string, number> | null }>`SELECT u.id, u.email_verified_at IS NOT NULL AS verified,
          jsonb_object_agg(r.status, r.n) FILTER (WHERE r.status IS NOT NULL) AS counts
         FROM app_user u LEFT JOIN (
           SELECT created_by, status, count(*) AS n FROM run GROUP BY created_by, status
         ) r ON r.created_by = u.id GROUP BY u.id`.execute(ctx.db);
      const byId = new Map(stats.rows.map(row => [Number(row.id), row]));
      return users.map(user => {
        const row = byId.get(user.id);
        return { ...userOut(user), email_verified: row?.verified, run_counts: row?.counts ?? {} };
      });
    },

    create_user: async (request) => {
      const body = request.body as z.infer<typeof UserCreate>;
      try {
        const created = await createUser(ctx.db, { email: body.email, passwordHash: await hashPassword(body.password), role: body.role });
        request.log.info({ actor: currentUser(request).id, target: created.id, role: created.role }, "create_user");
        return userOut(created);
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new ApiError(409, "Email đã tồn tại.", "EMAIL_TAKEN");
        throw error;
      }
    },

    update_user: async (request) => {
      const { user_id: id } = request.params as { user_id: number };
      const body = request.body as z.infer<typeof UserPatch>;
      if (body.role && id === currentUser(request).id) throw new ApiError(403, "Không thể tự đổi vai trò.", "FORBIDDEN");
      const passwordHash = body.password ? await hashPassword(body.password) : undefined;
      const updated = await ctx.db.transaction().execute(async (tx) => {
        const target = await getUser(tx, id);
        if (!target) throw new ApiError(404, "Không tìm thấy người dùng.");
        const demotes = target.isActive && target.role === "admin" && ((body.role && body.role !== "admin") || body.is_active === false);
        if (demotes && (await countAdmins(tx)) <= 1) throw new ApiError(409, "Phải còn ít nhất một admin đang hoạt động.", "LAST_ADMIN");
        const user = await updateUser(tx, id, {
          ...(body.role && { role: body.role }),
          ...(typeof body.is_active === "boolean" && { isActive: body.is_active }),
          ...(passwordHash && { passwordHash }),
        });
        // Credentials or access changed: existing sessions must log in again.
        if (body.password || body.is_active === false || body.role) await revokeUserTokens(tx, id);
        return user!;
      });
      request.log.info({ actor: currentUser(request).id, target: id, role: updated.role, active: updated.isActive, passwordChanged: !!passwordHash }, "update_user");
      return userOut(updated);
    },

    list_api_keys: async () => (await listApiKeys(ctx.db)).map(keyOut),

    create_api_key: async (request): Promise<z.infer<typeof ApiKeyCreated>> => {
      const body = request.body as z.infer<typeof ApiKeyCreate>;
      const unknown = body.scopes.filter((scope) => !(API_KEY_SCOPES as readonly string[]).includes(scope));
      if (body.scopes.length === 0 || unknown.length > 0) {
        throw new ApiError(422, `scopes phải chọn trong: ${API_KEY_SCOPES.join(", ")}.`, "INVALID_SCOPES", {
          errors: [{ path: "body.scopes", message: unknown.length > 0 ? `Không hỗ trợ: ${unknown.join(", ")}` : "Cần ít nhất một scope" }],
        });
      }
      const key = `sk_src_${opaqueToken()}`;
      const record = await createApiKey(ctx.db, {
        userId: currentUser(request).id,
        label: body.label,
        keyHash: sha256Hex(key),
        scopes: body.scopes,
        expiresAt: body.expires_at ? new Date(body.expires_at) : null,
      });
      return { ...keyOut(record), key };
    },

    revoke_api_key: async (request) => {
      const { key_id: id } = request.params as { key_id: number };
      if (!(await revokeApiKey(ctx.db, id))) throw new ApiError(404, "Không tìm thấy API key (hoặc đã thu hồi).");
    },
  };
}
