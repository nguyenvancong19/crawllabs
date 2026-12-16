/**
 * Evidence metadata and content (SAD 08 §8.3, SAD 09). Screenshots are served by presigned blob
 * URLs. Text and HTML are streamed by the API itself: HTML only as an inert sandboxed document
 * (`Content-Security-Policy: sandbox`, no scripts, no remote loads) or as a plain-text download.
 *
 * Besides a logged-in user, two tokens open content without an Authorization header:
 * - `signed` Excel links (HMAC bound to evidence, kind and export; the export must still be valid);
 * - short-lived UI tokens returned by `format=json`, so `<img>`/`<iframe>` can load the content.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";

import type { ContentUrl, EvidenceMeta } from "@sourcinghub/contracts";
import { exportLinkValid, getEvidenceMeta, type EvidenceMetaView } from "@sourcinghub/db";
import { verifyEvidenceToken, type EvidenceKind as SignedKind } from "@sourcinghub/export";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";

import type { AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import { API_PREFIX } from "@sourcinghub/contracts";
import type { Handlers } from "../http/routes.ts";
import { iso, notFound } from "./format.ts";

type Kind = "shot" | "thumb" | "html" | "text" | "json";
const UI_TOKEN_TTL_S = 600;
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const SANDBOX_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'";

export function evidenceMetaOut(e: EvidenceMetaView): z.infer<typeof EvidenceMeta> {
  return {
    id: e.id,
    source_type: e.sourceType as z.infer<typeof EvidenceMeta>["source_type"],
    url: e.url,
    final_url: e.finalUrl,
    fetched_at: iso(e.fetchedAt),
    http_status: e.httpStatus,
    render_mode: e.renderMode as z.infer<typeof EvidenceMeta>["render_mode"],
    has_shot: e.shotDone,
    upload_status: e.uploadStatus as z.infer<typeof EvidenceMeta>["upload_status"],
  };
}

// ─────────────────────────── UI content tokens ───────────────────────────

function uiSignature(secret: string, evidenceId: number, kind: Kind, view: string, exp: number): string {
  return createHmac("sha256", `evidence-ui:${secret}`).update(`${evidenceId}:${kind}:${view}:${exp}`).digest("base64url");
}

export function uiToken(secret: string, evidenceId: number, kind: Kind, view: string, now = Date.now()): { token: string; expiresAt: Date } {
  const exp = Math.floor(now / 1_000) + UI_TOKEN_TTL_S;
  return { token: `ui.${exp}.${uiSignature(secret, evidenceId, kind, view, exp)}`, expiresAt: new Date(exp * 1_000) };
}

function verifyUiToken(secret: string, evidenceId: number, kind: Kind, view: string, token: string): boolean {
  const match = /^ui\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match || Number(match[1]) * 1_000 < Date.now()) return false;
  const expected = Buffer.from(uiSignature(secret, evidenceId, kind, view, Number(match[1])));
  const given = Buffer.from(match[2]!);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Who may read this content: the logged-in user (authorizer ran) or a valid token. */
async function checkAccess(ctx: AppContext, request: FastifyRequest, evidence: EvidenceMetaView, kind: Kind, view: string, token: string | undefined): Promise<void> {
  if (request.principal) return;
  if (!token) throw new ApiError(401, "Cần đăng nhập.", "UNAUTHENTICATED");
  const owner = await ctx.db.selectFrom("run").innerJoin("app_user", "app_user.id", "run.created_by")
    .select("app_user.is_active").where("run.id", "=", String(evidence.runId)).executeTakeFirst();
  if (!owner?.is_active) throw new ApiError(403, "Liên kết không còn hiệu lực.", "INVALID_LINK");
  if (token.startsWith("ui.")) {
    if (verifyUiToken(ctx.settings.JWT_SECRET, evidence.id, kind, view, token)) return;
  } else if (ctx.settings.EVIDENCE_LINK_SECRET && (kind === "shot" || kind === "html")) {
    const exportId = verifyEvidenceToken(ctx.settings.EVIDENCE_LINK_SECRET, evidence.id, kind as SignedKind, token);
    if (exportId !== null && (await exportLinkValid(ctx.db, exportId, evidence.runId))) return;
  }
  throw new ApiError(403, "Link bằng chứng không hợp lệ hoặc đã hết hạn.", "INVALID_LINK");
}

function blobKey(evidence: EvidenceMetaView, kind: Kind): string {
  const key = { shot: evidence.shotDone ? evidence.keys.shot : null, thumb: evidence.shotDone ? evidence.keys.thumb : null, html: evidence.keys.raw, text: evidence.keys.text, json: evidence.keys.raw }[kind];
  if (!key) notFound(kind === "shot" || kind === "thumb" ? "ảnh chụp của bằng chứng này" : `nội dung ${kind} của bằng chứng này`);
  if (evidence.uploadStatus !== "uploaded") throw new ApiError(409, "Bằng chứng đang được tải lên kho, thử lại sau ít giây.", "NOT_UPLOADED");
  return key;
}

/** Navigation tricks a sandbox does not stop: auto-redirects and a <base> that re-targets links. */
const META_REFRESH = /<meta[^>]+http-equiv\s*=\s*["']?refresh[^>]*>/gi;
const BASE_TAG = /<base\b[^>]*>/gi;

function inertHtml(html: Buffer): string {
  return html.toString("utf8").replace(META_REFRESH, "").replace(BASE_TAG, "");
}

/** Browsers say where a response will render; sandboxed HTML is for <iframe> only, never a top-level page. */
const framed = (request: FastifyRequest) => {
  const dest = request.headers["sec-fetch-dest"];
  return dest === undefined || dest === "iframe";
};

async function streamContent(ctx: AppContext, request: FastifyRequest, reply: FastifyReply, evidence: EvidenceMetaView, kind: Kind, view: string): Promise<FastifyReply> {
  const raw = Buffer.from(await ctx.blob.get(blobKey(evidence, kind)));
  const body = gunzipSync(raw, { maxOutputLength: MAX_TEXT_BYTES });
  reply.header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer").header("cache-control", "private, max-age=300");
  if (kind === "html" && view === "sandbox" && framed(request)) {
    // Only the web UI may frame it (works whether evidence is served on the UI origin or its own).
    const csp = `${SANDBOX_CSP}; frame-ancestors 'self' ${new URL(ctx.settings.PUBLIC_BASE_URL).origin}`;
    return reply.header("content-security-policy", csp).type("text/html; charset=utf-8").send(inertHtml(body));
  }
  if (kind === "json") return reply.type("application/json; charset=utf-8").send(body);
  if (kind === "html") reply.header("content-disposition", `attachment; filename="evidence-${evidence.id}.html.txt"`);
  return reply.type("text/plain; charset=utf-8").send(body);
}

export function evidenceHandlers(ctx: AppContext): Handlers {
  return {
    get_evidence: async (request) => {
      const { evidence_id: id } = request.params as { evidence_id: number };
      return evidenceMetaOut((await getEvidenceMeta(ctx.db, id)) ?? notFound(`bằng chứng #${id}`));
    },

    get_evidence_content: async (request, reply) => {
      const { evidence_id: id } = request.params as { evidence_id: number };
      const q = request.query as { kind: Kind; format: "redirect" | "json"; view?: "sandbox"; token?: string };
      const view = q.view ?? "";
      const found = await getEvidenceMeta(ctx.db, id);
      // Anonymous token holders learn nothing about ids that do not exist.
      if (!found && !request.principal) throw new ApiError(403, "Link bằng chứng không hợp lệ hoặc đã hết hạn.", "INVALID_LINK");
      const evidence = found ?? notFound(`bằng chứng #${id}`);
      await checkAccess(ctx, request, evidence, q.kind, view, q.token);
      const key = blobKey(evidence, q.kind);

      if (q.kind === "shot" || q.kind === "thumb") {
        const url = await ctx.blob.presignGet(key, { ttlS: UI_TOKEN_TTL_S, contentType: "image/webp" });
        if (q.format === "json") return { url, expires_at: new Date(Date.now() + UI_TOKEN_TTL_S * 1_000).toISOString() } satisfies z.infer<typeof ContentUrl>;
        return reply.redirect(url, 302);
      }
      if (q.format === "json") {
        const { token, expiresAt } = uiToken(ctx.settings.JWT_SECRET, id, q.kind, view, Date.now());
        const params = new URLSearchParams({ kind: q.kind, ...(view && { view }), token });
        return { url: `${API_PREFIX}/evidence/${id}/content?${params}`, expires_at: expiresAt.toISOString() } satisfies z.infer<typeof ContentUrl>;
      }
      return streamContent(ctx, request, reply, evidence, q.kind, view);
    },
  };
}
