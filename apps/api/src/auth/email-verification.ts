import { sql } from "kysely";
import nodemailer from "nodemailer";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createUser, findUserForLogin } from "@sourcinghub/db";
import type { AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import { clientKey, hashPassword, opaqueToken, sha256Hex } from "./tokens.ts";

const emailBody = z.strictObject({ email: z.email().max(254) });
const registerBody = emailBody.extend({ password: z.string().min(12).max(256) });
const tokenBody = z.strictObject({ token: z.string().min(40).max(128) });

export async function emailVerified(ctx: AppContext, userId: number): Promise<boolean> {
  const result = await sql<{ verified: boolean }>`SELECT email_verified_at IS NOT NULL AS verified FROM app_user WHERE id = ${userId}`.execute(ctx.db);
  return result.rows[0]?.verified === true;
}

async function sendVerification(ctx: AppContext, email: string): Promise<void> {
  const user = await findUserForLogin(ctx.db, email);
  if (!user || await emailVerified(ctx, user.id)) return;
  if (!process.env.SMTP_HOST || !process.env.MAIL_FROM) {
    throw new ApiError(503, "Máy chủ chưa cấu hình SMTP. Vui lòng liên hệ quản trị viên.", "MAIL_UNAVAILABLE");
  }
  const token = opaqueToken();
  const created = await ctx.db.transaction().execute(async tx => {
    await sql`SELECT id FROM app_user WHERE id = ${user.id} FOR UPDATE`.execute(tx);
    const recent = await sql<{ recent: boolean }>`SELECT EXISTS(SELECT 1 FROM email_verification WHERE user_id = ${user.id} AND created_at > now() - interval '60 seconds') AS recent`.execute(tx);
    if (recent.rows[0]?.recent) return false;
    await sql`DELETE FROM email_verification WHERE user_id = ${user.id}`.execute(tx);
    await sql`INSERT INTO email_verification(token_hash,user_id,expires_at) VALUES (${sha256Hex(token)},${user.id},now()+interval '24 hours')`.execute(tx);
    return true;
  });
  if (!created) return;
  const url = new URL("/login", ctx.settings.PUBLIC_BASE_URL);
  url.hash = new URLSearchParams({ verify: token }).toString();
  const transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT ?? 587),
    secure: process.env.SMTP_SECURE === "true",
    requireTLS: process.env.NODE_ENV === "production" && process.env.SMTP_SECURE !== "true",
    ...(process.env.SMTP_USER ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD ?? "" } } : {}),
    connectionTimeout: 10000, socketTimeout: 15000,
  });
  try {
    await transport.sendMail({
      from: process.env.MAIL_FROM, to: email,
      subject: "Xác minh email SourcingHub",
      text: `Xác minh tài khoản SourcingHub bằng liên kết bên dưới. Liên kết dùng một lần, có hiệu lực 24 giờ.

${url}

Nếu bạn không đăng ký, hãy bỏ qua thư này.`,
    });
  } catch {
    await sql`DELETE FROM email_verification WHERE token_hash = ${sha256Hex(token)}`.execute(ctx.db);
    throw new ApiError(503, "Chưa gửi được email. Vui lòng dùng Gửi lại email xác minh.", "MAIL_UNAVAILABLE");
  } finally {
    transport.close();
  }
}

export function registerEmailRoutes(app: FastifyInstance, ctx: AppContext): void {
  const limit = (ip: string) => {
    if (ctx.loginLimiter.take("signup:" + clientKey(ip))) throw new ApiError(429, "Quá nhiều yêu cầu. Vui lòng thử lại sau.", "RATE_LIMITED");
  };
  app.post("/api/v1/auth/register", { schema: { body: registerBody } }, async request => {
    limit(request.ip);
    const { email: raw, password } = registerBody.parse(request.body);
    const email = raw.toLowerCase();
    const passwordHash = await hashPassword(password);
    try {
      await ctx.db.transaction().execute(async tx => {
        const user = await createUser(tx, { email, passwordHash, role: "operator" });
        await sql`UPDATE app_user SET email_verified_at = NULL WHERE id = ${user.id}`.execute(tx);
      });
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
    }
    await sendVerification(ctx, email);
    return { message: "Nếu tài khoản cần xác minh, email hướng dẫn đã được gửi. Kiểm tra cả thư mục Spam." };
  });
  app.post("/api/v1/auth/resend-verification", { schema: { body: emailBody } }, async request => {
    limit(request.ip);
    const { email } = emailBody.parse(request.body);
    await sendVerification(ctx, email.toLowerCase());
    return { message: "Nếu tài khoản cần xác minh, email hướng dẫn đã được gửi. Có thể gửi lại sau 60 giây." };
  });
  app.post("/api/v1/auth/verify-email", { schema: { body: tokenBody } }, async request => {
    limit(request.ip);
    const { token } = tokenBody.parse(request.body);
    const ok = await ctx.db.transaction().execute(async tx => {
      const result = await sql<{ user_id: string }>`DELETE FROM email_verification WHERE token_hash = ${sha256Hex(token)} AND expires_at > now() RETURNING user_id`.execute(tx);
      const id = result.rows[0]?.user_id;
      if (!id) return false;
      await sql`UPDATE app_user SET email_verified_at = now() WHERE id = ${id}`.execute(tx);
      await sql`DELETE FROM email_verification WHERE user_id = ${id}`.execute(tx);
      return true;
    });
    if (!ok) throw new ApiError(400, "Liên kết đã dùng hoặc hết hạn. Hãy gửi lại email xác minh.", "INVALID_VERIFICATION");
    return { message: "Email đã được xác minh. Bạn có thể đăng nhập." };
  });
}
