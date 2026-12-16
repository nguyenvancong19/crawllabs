import { http, HttpResponse } from "msw";

import type { components } from "@/api/schema";

import { db, nextId, roleOf } from "./db";
import { problem } from "./problem";

type ProxyOut = components["schemas"]["ProxyOut"];

const API = "/api/v1";
const LINE = /^(?:(https?|socks5):\/\/)?(?:([^:@\s]+)(?::([^@\s]*))?@)?([A-Za-z0-9.-]+):(\d{1,5})(?::([^:\s]+):(\S+))?$/;

const masked = (scheme: string, host: string, port: number, user: string | null) => `${scheme}://${user ? `${user}:***@` : ""}${host}:${port}`;

/** Demo proxies: "dead" hosts fail the check, others exit from a Guangzhou address. */
export const proxyHandlers = [
  http.get(`${API}/proxies`, ({ request }) => (roleOf(request) === "admin" ? HttpResponse.json(db.proxies) : problem(403, "Cần quyền quản trị."))),
  http.get(`${API}/proxies/website`, () => HttpResponse.json(db.websiteProxy)),
  http.put(`${API}/proxies/website`, async ({ request }) => {
    const body = (await request.json()) as { proxy_id: number | null; use: "fallback" | "always" };
    const proxy = body.proxy_id === null ? null : db.proxies.find((p) => p.id === body.proxy_id);
    if (body.proxy_id !== null && !proxy?.enabled) return problem(409, "Proxy chưa được bật: ghi duyệt của Bên A trước (HĐ 6.4).");
    db.websiteProxy = { proxy_id: proxy?.id ?? null, label: proxy?.label ?? null, use: body.use };
    return HttpResponse.json(db.websiteProxy);
  }),
  http.post(`${API}/proxies/bulk`, async ({ request }) => {
    const body = (await request.json()) as { text: string; label_prefix: string };
    const errors: { line: number; reason: string }[] = [];
    let added = 0;
    body.text.split(/\r?\n/).forEach((raw, index) => {
      const line = raw.trim();
      if (!line || line.startsWith("#")) return;
      const m = LINE.exec(line);
      if (!m) return void errors.push({ line: index + 1, reason: "Không đọc được địa chỉ proxy" });
      const scheme = m[1] ?? "http";
      const user = m[2] ?? m[6] ?? null;
      const n = db.proxies.length + 1;
      db.proxies.push({
        id: nextId(), label: `${body.label_prefix}-${n}`, url_masked: masked(scheme, m[4]!, Number(m[5]), user), scheme: scheme as ProxyOut["scheme"],
        status: "untested", exit_ip: null, country: null, latency_ms: null, last_error: null, checked_at: null, enabled: false,
        approved_at: null, approved_by: null, approval_ref: null, assigned_profile_count: 0,
      });
      added++;
    });
    return HttpResponse.json({ added, errors }, { status: 201 });
  }),
  http.post(`${API}/proxies/:id/probe`, ({ params }) => {
    const proxy = db.proxies.find((p) => p.id === Number(params.id));
    if (!proxy) return problem(404, "Không tìm thấy proxy.");
    const dead = proxy.url_masked.includes("dead");
    Object.assign(proxy, dead
      ? { status: "error", last_error: "Connect Timeout Error", exit_ip: null, country: null, latency_ms: null }
      : { status: "ok", last_error: null, exit_ip: "203.0.113.9", country: "CN", latency_ms: 180 }, { checked_at: new Date().toISOString() });
    return HttpResponse.json({ accepted: true }, { status: 202 });
  }),
  http.post(`${API}/proxies/:id/approve`, async ({ params, request }) => {
    const proxy = db.proxies.find((p) => p.id === Number(params.id));
    if (!proxy) return problem(404, "Không tìm thấy proxy.");
    if (proxy.status !== "ok") return problem(409, "Thử proxy thành công trước khi bật.");
    const { approval_ref } = (await request.json()) as { approval_ref: string };
    Object.assign(proxy, { enabled: true, approval_ref, approved_by: "admin@example.com", approved_at: new Date().toISOString() });
    return HttpResponse.json(proxy);
  }),
  http.post(`${API}/proxies/:id/revoke`, ({ params }) => {
    const proxy = db.proxies.find((p) => p.id === Number(params.id));
    if (!proxy) return problem(404, "Không tìm thấy proxy.");
    proxy.enabled = false;
    return HttpResponse.json(proxy);
  }),
  http.delete(`${API}/proxies/:id`, ({ params }) => {
    const proxy = db.proxies.find((p) => p.id === Number(params.id));
    if (!proxy) return problem(404, "Không tìm thấy proxy.");
    if (db.websiteProxy.label === proxy.label) return problem(409, `Proxy “${proxy.label}” đang dùng cho tải trang.`);
    db.proxies = db.proxies.filter((p) => p !== proxy);
    return new HttpResponse(null, { status: 204 });
  }),
];
