/**
 * Outbound proxies (HĐ 6.4): added and tested here, turned on only with Bên A's approval reference,
 * then chosen for website fetching (`website.proxy` in a new sources config version).
 */
import type { ProxyApprove, ProxyBulkCreate, ProxyOut, ProxyPatch, WebsiteProxyOut, WebsiteProxyPut } from "@sourcinghub/contracts";
import { sourcesConfigSchema } from "@sourcinghub/core";
import {
  appendRunEvent, approveProxy, deleteProxy, disableProxy, getProxy, getProxyByLabel, listProxies, recordProxyCheck, renameProxy,
  saveConfigVersion, saveProxy, setProxySecret, type ProxyRecord,
} from "@sourcinghub/db";
import { openProxy, parseProxyLines, proxyDisplay, proxySecretContext, type SecretBox } from "@sourcinghub/infra";
import type { z } from "zod";

import { currentUser } from "../auth/authorize.ts";
import { activeConfigBody, type AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { iso, notFound } from "./format.ts";

const MAX_PROXIES_PER_PASTE = 200;

function proxyOut(p: ProxyRecord): z.infer<typeof ProxyOut> {
  return {
    id: p.id, label: p.label, url_masked: proxyDisplay(p), scheme: p.scheme, status: p.status, exit_ip: p.exitIp, country: p.country,
    latency_ms: p.latencyMs, last_error: p.lastError, checked_at: p.checkedAt ? iso(p.checkedAt) : null, enabled: p.enabled,
    approved_at: p.approvedAt ? iso(p.approvedAt) : null, approved_by: p.approvedBy, approval_ref: p.approvalRef,
    assigned_profile_count: p.assignedProfiles,
  };
}

function boxOf(ctx: AppContext): SecretBox {
  if (!ctx.secretBox) throw new ApiError(503, "Máy chủ chưa đặt SECRETS_KEK nên không lưu được mật khẩu proxy.", "SECRETS_DISABLED");
  return ctx.secretBox;
}

/** The website proxy of the active sources config. */
async function websiteProxy(ctx: AppContext): Promise<{ label: string | null; use: "fallback" | "always" }> {
  return sourcesConfigSchema.parse((await activeConfigBody(ctx.db, "sources")) ?? {}).website.proxy;
}

export function proxyHandlers(ctx: AppContext): Handlers {
  const proxyOr404 = async (request: { params: unknown }) => {
    const { proxy_id: id } = request.params as { proxy_id: number };
    return (await getProxy(ctx.db, id)) ?? notFound(`proxy #${id}`);
  };
  const ensureNotWebsiteProxy = async (proxy: ProxyRecord, action: string) => {
    if ((await websiteProxy(ctx)).label === proxy.label) {
      throw new ApiError(409, `Proxy “${proxy.label}” đang dùng cho tải trang: chọn proxy khác hoặc tắt ở mục “Dùng cho tải trang” trước khi ${action}.`, "PROXY_IN_USE");
    }
  };

  return {
    list_proxies: async () => (await listProxies(ctx.db)).map(proxyOut),

    create_proxies_bulk: async (request, reply) => {
      const body = request.body as z.infer<typeof ProxyBulkCreate>;
      const box = boxOf(ctx);
      const { proxies, errors } = parseProxyLines(body.text);
      if (proxies.length > MAX_PROXIES_PER_PASTE) throw new ApiError(422, `Tối đa ${MAX_PROXIES_PER_PASTE} proxy mỗi lần.`, "INVALID_INPUT");
      const prefix = body.label_prefix.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 30) || "proxy";
      const taken = new Set((await listProxies(ctx.db)).map((p) => p.label));
      let added = 0;
      await ctx.db.transaction().execute(async (tx) => {
        for (const proxy of proxies) {
          let n = 1;
          while (taken.has(`${prefix}-${n}`)) n++;
          const label = `${prefix}-${n}`;
          taken.add(label);
          const id = await saveProxy(tx, { label, scheme: proxy.scheme, host: proxy.host, port: proxy.port, username: proxy.username });
          if (proxy.password) await setProxySecret(tx, id, box.seal(proxy.password, proxySecretContext(id)));
          added++;
        }
      });
      reply.code(201);
      return { added, errors };
    },

    update_proxy: async (request) => {
      const proxy = await proxyOr404(request);
      const { label } = request.body as z.infer<typeof ProxyPatch>;
      const next = label?.trim().toLowerCase();
      if (next && next !== proxy.label) {
        if (!/^[a-z0-9_-]{1,40}$/.test(next)) throw new ApiError(422, "Tên proxy chỉ gồm a-z 0-9 _ - (tối đa 40 ký tự).", "INVALID_INPUT", { errors: [{ path: "body.label", message: "a-z 0-9 _ -" }] });
        await ensureNotWebsiteProxy(proxy, "đổi tên");
        if (!(await renameProxy(ctx.db, proxy.id, next))) throw new ApiError(409, `Đã có proxy tên “${next}”.`, "CONFLICT");
      }
      return proxyOut((await getProxy(ctx.db, proxy.id))!);
    },

    delete_proxy: async (request, reply) => {
      const proxy = await proxyOr404(request);
      await ensureNotWebsiteProxy(proxy, "xóa");
      await deleteProxy(ctx.db, proxy.id);
      reply.code(204);
    },

    probe_proxy: async (request, reply) => {
      const proxy = await proxyOr404(request);
      try {
        const result = await ctx.checkProxy(openProxy(proxy, boxOf(ctx)));
        await recordProxyCheck(ctx.db, proxy.id, { ok: true, ...result });
        await appendRunEvent(ctx.db, null, { type: "proxy.probe_result", proxy_id: proxy.id, status: "ok", exit_ip: result.exitIp, country: result.country, latency_ms: result.latencyMs });
      } catch (error) {
        if (error instanceof ApiError) throw error;
        const message = (error as Error).message.slice(0, 300);
        await recordProxyCheck(ctx.db, proxy.id, { ok: false, error: message });
        await appendRunEvent(ctx.db, null, { type: "proxy.probe_result", proxy_id: proxy.id, status: "error", error: message });
      }
      reply.code(202);
      return { accepted: true };
    },

    approve_proxy: async (request) => {
      const proxy = await proxyOr404(request);
      const { approval_ref: ref } = request.body as z.infer<typeof ProxyApprove>;
      if (proxy.status !== "ok") throw new ApiError(409, "Bấm “Thử” và đợi kết quả thành công trước khi bật proxy (HĐ 6.4: test rồi mới duyệt).", "PROXY_NOT_TESTED");
      await approveProxy(ctx.db, proxy.id, { ref: ref.trim(), userId: currentUser(request).id });
      return proxyOut((await getProxy(ctx.db, proxy.id))!);
    },

    revoke_proxy: async (request) => {
      const proxy = await proxyOr404(request);
      await disableProxy(ctx.db, proxy.id);
      return proxyOut((await getProxy(ctx.db, proxy.id))!);
    },

    get_website_proxy: async (): Promise<z.infer<typeof WebsiteProxyOut>> => {
      const current = await websiteProxy(ctx);
      const proxy = current.label ? await getProxyByLabel(ctx.db, current.label) : null;
      return { proxy_id: proxy?.id ?? null, label: current.label, use: current.use };
    },

    set_website_proxy: async (request): Promise<z.infer<typeof WebsiteProxyOut>> => {
      const body = request.body as z.infer<typeof WebsiteProxyPut>;
      const proxy = body.proxy_id === null ? null : ((await getProxy(ctx.db, body.proxy_id)) ?? notFound(`proxy #${body.proxy_id}`));
      if (proxy && !proxy.enabled) throw new ApiError(409, `Proxy “${proxy.label}” chưa được bật: ghi duyệt của Bên A trước (HĐ 6.4).`, "PROXY_NOT_ENABLED");
      const active = (await activeConfigBody(ctx.db, "sources")) ?? {};
      const website = (active.website ?? {}) as Record<string, unknown>;
      const next = { ...active, website: { ...website, proxy: { label: proxy?.label ?? null, use: body.use } } };
      sourcesConfigSchema.parse(next);
      await ctx.db.transaction().execute((tx) => saveConfigVersion(tx, "sources", next, { activate: true, createdBy: currentUser(request).id, note: proxy ? `Proxy tải trang: ${proxy.label} (${body.use})` : "Tắt proxy tải trang" }));
      return { proxy_id: proxy?.id ?? null, label: proxy?.label ?? null, use: body.use };
    },
  };
}
