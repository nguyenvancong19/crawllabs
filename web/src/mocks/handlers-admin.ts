import { http, HttpResponse } from "msw";
import { parse } from "yaml";

import type { ConfigKind, ConfigVersionBody, ConfigVersionOut, UserCreate, UserPatch } from "@/api/types";

import { db, nextId, roleOf } from "./db";
import { SOURCE_HEALTH, usageFor } from "./fixtures-admin";
import { jsonDiff } from "./json-diff";
import { problem } from "./problem";

const API = "/api/v1";
const ADMIN_KINDS = new Set<string>(["sources", "llm", "budget", "notify"]);

type FieldError = { path: string; message: string };

const forbidden = () => problem(403, "Bạn không có quyền thực hiện thao tác này.");
const isAdmin = (request: Request) => roleOf(request) === "admin";
const canEditKind = (request: Request, kind: string) =>
  isAdmin(request) || (roleOf(request) === "operator" && !ADMIN_KINDS.has(kind));

function toOut({ body: _body, ...rest }: ConfigVersionBody): ConfigVersionOut {
  void _body;
  return rest;
}

const activeOf = (kind: string) => db.configs.find((c) => c.kind === kind && c.is_active);

/** Parse the raw YAML editor text and run a couple of semantic checks like the API would. */
function parseConfig(kind: string, text: string): { body: Record<string, unknown> | null; errors: FieldError[] } {
  let parsed: unknown;
  try {
    parsed = parse(text);
  } catch (error) {
    return { body: null, errors: [{ path: "", message: `YAML không hợp lệ: ${error instanceof Error ? error.message : "lỗi cú pháp"}` }] };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { body: null, errors: [{ path: "", message: "Cấu hình phải là một object YAML." }] };
  }
  const body = parsed as Record<string, unknown>;
  const errors: FieldError[] = [];
  if (kind === "scoring" && typeof body.weights === "object" && body.weights !== null) {
    const sum = Object.values(body.weights as Record<string, unknown>).reduce<number>((acc, v) => acc + (typeof v === "number" ? v : 0), 0);
    if (Math.abs(sum - 1) > 0.001) errors.push({ path: "weights", message: `Tổng trọng số phải bằng 1 (hiện ${sum.toFixed(2)}).` });
  }
  return { body, errors };
}

const configHandlers = [
  http.get(`${API}/configs`, () =>
    HttpResponse.json(Object.fromEntries(db.configs.filter((c) => c.is_active).map((c) => [c.kind, toOut(c)])))),
  http.get(`${API}/configs/:kind/versions`, ({ params }) =>
    HttpResponse.json(db.configs.filter((c) => c.kind === params.kind).sort((a, b) => b.id - a.id).map(toOut))),
  http.get(`${API}/configs/:kind/versions/:vid`, ({ params }) => {
    const version = db.configs.find((c) => c.kind === params.kind && c.id === Number(params.vid));
    return version ? HttpResponse.json(version) : problem(404, "Không tìm thấy version.");
  }),
  http.get(`${API}/configs/:kind/schema`, () => HttpResponse.json({ type: "object", additionalProperties: true })),
  http.post(`${API}/configs/:kind/validate`, async ({ params, request }) => {
    const kind = String(params.kind);
    const { body, errors } = parseConfig(kind, await request.text());
    const diff = body ? jsonDiff(activeOf(kind)?.body ?? {}, body) : null;
    return HttpResponse.json({ valid: errors.length === 0, errors, diff });
  }),
  http.post(`${API}/configs/:kind`, async ({ params, request }) => {
    const kind = String(params.kind) as ConfigKind;
    if (!canEditKind(request, kind)) return forbidden();
    const { body, errors } = parseConfig(kind, await request.text());
    if (!body || errors.length) return problem(422, "Cấu hình chưa hợp lệ.", errors);
    const activate = new URL(request.url).searchParams.get("activate") === "true";
    const previous = activeOf(kind);
    const id = nextId();
    const created: ConfigVersionBody = {
      id, kind, body, is_active: activate, note: null, schema_ver: "1", sha256: `${kind}-${id}`.padEnd(64, "0"),
      created_at: new Date().toISOString(), created_by: "you@example.com",
    };
    db.configs = [...db.configs.map((c) => (activate && c.kind === kind ? { ...c, is_active: false } : c)), created];
    return HttpResponse.json({ id, is_active: activate, sha256: created.sha256, diff: jsonDiff(previous?.body ?? {}, body) }, { status: 201 });
  }),
  http.post(`${API}/configs/:kind/versions/:vid/activate`, ({ params, request }) => {
    const kind = String(params.kind);
    if (!canEditKind(request, kind)) return forbidden();
    const vid = Number(params.vid);
    if (!db.configs.some((c) => c.kind === kind && c.id === vid)) return problem(404, "Không tìm thấy version.");
    db.configs = db.configs.map((c) => (c.kind === kind ? { ...c, is_active: c.id === vid } : c));
    return HttpResponse.json(toOut(db.configs.find((c) => c.id === vid)!));
  }),
];

const settingsHandlers = [
  http.get(`${API}/llm/providers`, () => HttpResponse.json(db.llm)),
  http.put(`${API}/llm/providers/:name/secret`, ({ params, request }) => {
    if (!isAdmin(request)) return forbidden();
    db.llm = db.llm.map((p) => (p.name === params.name ? { ...p, has_secret: true, updated_at: new Date().toISOString() } : p));
    return new HttpResponse(null, { status: 204 });
  }),
  http.post(`${API}/llm/test`, async ({ request }) => {
    const { provider } = (await request.json()) as { provider: string; model: string };
    const configured = db.llm.find((p) => p.name === provider)?.has_secret;
    return HttpResponse.json(configured ? { ok: true, latency_ms: 412, error: null } : { ok: false, latency_ms: null, error: "Chưa có API key cho nhà cung cấp này." });
  }),
  http.get(`${API}/sources/nexscope/credentials`, ({ request }) => roleOf(request) === "viewer" ? forbidden() : HttpResponse.json({ source: "nexscope", label: "Nexscope 1688 — khóa riêng của bạn", has_secret: false, updated_at: null })),
  http.get(`${API}/sources/credentials`, () => HttpResponse.json(db.credentials)),
  http.put(`${API}/sources/:source/credentials`, async ({ params, request }) => {
    if (!isAdmin(request)) return forbidden();
    const body = (await request.json()) as { login?: string; password?: string };
    if (!body.login || !body.password) return problem(422, "Thiếu login hoặc password.");
    db.credentials = db.credentials.map((c) => (c.source === params.source ? { ...c, has_secret: true, updated_at: new Date().toISOString() } : c));
    return new HttpResponse(null, { status: 204 });
  }),
  http.get(`${API}/sources/health`, () => HttpResponse.json(SOURCE_HEALTH)),
  http.get(`${API}/usage`, ({ request }) => HttpResponse.json(usageFor(new URL(request.url).searchParams.get("group_by") ?? "day"))),
];

const userHandlers = [
  http.get(`${API}/users`, ({ request }) => (isAdmin(request) ? HttpResponse.json(db.users) : forbidden())),
  http.post(`${API}/users`, async ({ request }) => {
    if (!isAdmin(request)) return forbidden();
    const body = (await request.json()) as UserCreate;
    if (db.users.some((u) => u.email === body.email)) return problem(409, "Email đã tồn tại.", [{ path: "body.email", message: "Email đã tồn tại." }]);
    const user = { id: nextId(), email: body.email, role: body.role, is_active: true, created_at: new Date().toISOString() };
    db.users = [...db.users, user];
    return HttpResponse.json(user, { status: 201 });
  }),
  http.patch(`${API}/users/:uid`, async ({ params, request }) => {
    if (!isAdmin(request)) return forbidden();
    const patch = (await request.json()) as UserPatch;
    const current = db.users.find((u) => u.id === Number(params.uid));
    if (!current) return problem(404, "Không tìm thấy người dùng.");
    const next = { ...current, ...(patch.role ? { role: patch.role } : {}), ...(patch.is_active != null ? { is_active: patch.is_active } : {}) };
    db.users = db.users.map((u) => (u.id === next.id ? next : u));
    return HttpResponse.json(next);
  }),
];

export const adminHandlers = [...configHandlers, ...settingsHandlers, ...userHandlers];
