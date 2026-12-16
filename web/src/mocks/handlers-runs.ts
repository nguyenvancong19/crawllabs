import { http, HttpResponse, sse, type ServerSentEventMessage } from "msw";

import type { KeywordPreview, KeywordPreviewRequest, RunCreate, RunDetail, SupplierListItem } from "@/api/types";

import { db, findRun, nextId, paginate, replaceRun, roleOf } from "./db";
import { META, REGIONS } from "./fixtures";
import { attemptsFor, QUERY_LOG, SNAPSHOTS, SUPPLIERS } from "./fixtures-results";
import { problem } from "./problem";
import { simulateRunTick, type MockSseEventMap, type MockSseMessage } from "./simulate";

/** Named events carry one of the SseEventData members; msw cannot narrow a union event name itself. */
const toSse = (m: MockSseMessage) => m as ServerSentEventMessage<MockSseEventMap>;

const API = "/api/v1";
const limitOf = (url: URL, fallback: number) => Number(url.searchParams.get("limit") ?? fallback);

function requireOperator(request: Request) {
  const role = roleOf(request);
  return role === "admin" || role === "operator" ? null : problem(403, "Bạn không có quyền thực hiện thao tác này.");
}

function withRun(id: string | readonly string[] | undefined, fn: (run: RunDetail) => Response | Promise<Response>) {
  const run = findRun(Number(id));
  return run ? fn(run) : problem(404, "Không tìm thấy lần chạy.");
}

function validateCreate(body: RunCreate): Array<{ path: string; message: string }> {
  const errors: Array<{ path: string; message: string }> = [];
  if (!body.brand_keys?.length) errors.push({ path: "body.brand_keys", message: "Chọn ít nhất một brand." });
  if (!body.city_key) errors.push({ path: "body.city_key", message: "Chọn thành phố." });
  if (!body.supplier_types?.length) errors.push({ path: "body.supplier_types", message: "Chọn ít nhất một loại hình." });
  return errors;
}

function createRun(body: RunCreate): RunDetail {
  const id = nextId();
  const brands = body.brand_keys.map((key) => META.brands.find((b) => b.key === key)?.name_en ?? key).join(", ");
  const city = areaLabel(body.city_key);
  const total = body.brand_keys.length * 24 + body.extra_keywords.length * 2;
  return {
    id, label: `${brands} · ${city} · #${id}`, status: "running", has_open_human_task: false, archived_at: null,
    brand_keys: body.brand_keys, city_key: body.city_key, supplier_types: body.supplier_types, mode: body.mode,
    created_at: new Date().toISOString(), started_at: new Date().toISOString(), finished_at: null,
    config_versions: {}, criteria: body.criteria, extra_keywords: body.extra_keywords, failure_reason: null,
    reference_list_id: null, sources: body.sources ?? ["baidu", "bing_cn"],
    progress: { queries: { total, ok: 0, error: 0, blocked: 0, waiting: 0, pending: total }, suppliers: 0, shortlist: 0, snapshot_seq: null, cost_usd: 0 },
  };
}

function filterSuppliers(url: URL): SupplierListItem[] {
  const p = url.searchParams;
  const q = p.get("q")?.toLowerCase();
  const level = p.get("flag_level") as "critical" | "warning" | "check" | "note" | null;
  const items = SUPPLIERS.filter((s) =>
    (p.get("list") === "outside" ? s.region_status === "outside" : p.get("list") === "long" ? s.region_status !== "outside" : s.in_shortlist)
    && (!q || `${s.name ?? ""} ${s.legal_name ?? ""}`.toLowerCase().includes(q))
    && (!p.get("type") || s.supplier_type === p.get("type"))
    && (!level || s.risk_summary[level] > 0)
    && (!p.get("verification") || Object.values(s.verification).includes(p.get("verification") as never))
    && (p.get("is_new") === null || String(s.is_new) === p.get("is_new"))
    && (!p.get("group") || s.priority_group === p.get("group"))
    && (!p.get("follow_up") || s.follow_up === p.get("follow_up")));
  const sort = p.get("sort") ?? "-score";
  const sorted = [...items].sort((a, b) =>
    sort === "score" ? a.score_total - b.score_total
      : sort === "name" ? (a.name ?? "").localeCompare(b.name ?? "")
        : sort === "rank" ? (a.shortlist_rank ?? 999) - (b.shortlist_rank ?? 999)
          : sort === "group" ? (a.priority_group ?? "Z").localeCompare(b.priority_group ?? "Z") || b.score_total - a.score_total
          : b.score_total - a.score_total);
  return sorted;
}

function areaLabel(key: string): string {
  const preset = META.cities.find((c) => c.key === key)?.label;
  if (preset) return preset;
  const path = [key.slice(0, 2), key.slice(0, 4), key].filter((code, i, all) => code.length >= 2 && all.indexOf(code) === i);
  const names = path.map((code) => Object.values(REGIONS).flat().find((r) => r.code === code)?.name).filter(Boolean);
  return names.length > 0 ? names.join(" ") : key;
}

/** Templates per source, like core planQueries (brand × type term × area). */
function previewKeywords(body: KeywordPreviewRequest): KeywordPreview {
  const area = areaLabel(body.city_key).split(" ").at(-1) ?? body.city_key;
  const brands = body.brand_keys.map((key) => META.brands.find((b) => b.key === key)?.name_cn ?? key);
  const terms = ["批发", "总代理"];
  const sources = body.sources?.length ? body.sources : ["baidu", "bing_cn"];
  const queries = sources.flatMap((source) => [
    ...body.extra_keywords.map((text) => ({ source, text, origin: "extra" as const })),
    ...brands.flatMap((brand) => terms.map((term) => ({ source, text: `${brand} ${term} ${area}`, origin: "template" as const }))),
  ]);
  return { area_label: areaLabel(body.city_key), queries, max_queries_per_source: 30, llm_variants: { enabled: true, max: 8 } };
}

const runHandlers = [
  http.get(`${API}/meta/regions`, ({ request }) => {
    const parent = new URL(request.url).searchParams.get("parent");
    return HttpResponse.json(REGIONS[parent ?? "provinces"] ?? []);
  }),
  http.post(`${API}/runs/keyword-preview`, async ({ request }) => {
    const denied = requireOperator(request);
    if (denied) return denied;
    const body = (await request.json()) as KeywordPreviewRequest;
    const errors = validateCreate({ ...body, mode: "realtime", criteria: {}, config_overrides: {} });
    if (errors.length) {
      return HttpResponse.json({ type: "about:blank", title: "Invalid", status: 422, detail: "Dữ liệu chưa hợp lệ.", errors }, { status: 422, headers: { "Content-Type": "application/problem+json" } });
    }
    return HttpResponse.json(previewKeywords(body));
  }),
  http.get(`${API}/runs`, ({ request }) => {
    const url = new URL(request.url);
    const status = url.searchParams.get("status");
    const archived = url.searchParams.get("include_archived") === "true";
    const runs = db.runs.filter((r) => (archived || !r.archived_at) && (!status || r.status === status));
    return HttpResponse.json(paginate(runs, url.searchParams.get("cursor"), limitOf(url, 50)));
  }),
  http.post(`${API}/runs`, async ({ request }) => {
    const denied = requireOperator(request);
    if (denied) return denied;
    const key = request.headers.get("Idempotency-Key");
    const existing = key ? findRun(db.idempotency.get(key) ?? -1) : undefined;
    if (existing) return HttpResponse.json(existing, { status: 201 });
    const body = (await request.json()) as RunCreate;
    const errors = validateCreate(body);
    if (errors.length) {
      return HttpResponse.json({ type: "about:blank", title: "Invalid", status: 422, detail: "Dữ liệu chưa hợp lệ.", errors }, { status: 422, headers: { "Content-Type": "application/problem+json" } });
    }
    const run = createRun(body);
    db.runs = [run, ...db.runs];
    if (key) db.idempotency.set(key, run.id);
    return HttpResponse.json(run, { status: 201 });
  }),
  http.get(`${API}/runs/:id`, ({ params }) => withRun(params.id, (run) => HttpResponse.json(run))),
  http.post(`${API}/runs/:id/cancel`, ({ params, request }) =>
    requireOperator(request) ?? withRun(params.id, (run) => {
      const next = { ...run, status: "cancelled" as const, finished_at: new Date().toISOString() };
      replaceRun(next);
      return HttpResponse.json(next);
    })),
  http.post(`${API}/runs/:id/archive`, ({ params, request }) =>
    roleOf(request) !== "admin" ? problem(403, "Chỉ quản trị viên được lưu trữ.") : withRun(params.id, (run) => {
      const next = { ...run, archived_at: new Date().toISOString() };
      replaceRun(next);
      return HttpResponse.json(next);
    })),
  http.post(`${API}/runs/:id/recompute`, ({ params, request }) =>
    requireOperator(request) ?? withRun(params.id, () => HttpResponse.json({ recompute_request_id: crypto.randomUUID() }, { status: 202 }))),
  http.post(`${API}/runs/:id/retry-blocked`, ({ params, request }) =>
    requireOperator(request) ?? withRun(params.id, () => HttpResponse.json({ accepted: true }, { status: 202 }))),
];

const resultHandlers = [
  http.get(`${API}/runs/:id/queries`, ({ params, request }) => withRun(params.id, () => {
    const url = new URL(request.url);
    const source = url.searchParams.get("source");
    const status = url.searchParams.get("status");
    const expand = url.searchParams.get("expand") === "attempts";
    const items = QUERY_LOG.filter((q) => (!source || q.source === source) && (!status || q.status === status))
      .map((q) => (expand ? { ...q, attempt_log: attemptsFor(q) } : q));
    return HttpResponse.json(paginate(items, url.searchParams.get("cursor"), limitOf(url, 100)));
  })),
  http.get(`${API}/runs/:id/snapshots`, ({ params }) => withRun(params.id, () => HttpResponse.json(SNAPSHOTS))),
  http.get(`${API}/runs/:id/suppliers`, ({ params, request }) => withRun(params.id, () => {
    const url = new URL(request.url);
    return HttpResponse.json(paginate(filterSuppliers(url), url.searchParams.get("cursor"), limitOf(url, 100)));
  })),
];

const ticketHandler = http.post(`${API}/events/ticket`, () =>
  HttpResponse.json({ ticket: crypto.randomUUID(), expires_at: new Date(Date.now() + 60_000).toISOString() }, { status: 201 }));

/** msw's sse() throws without EventSource (jsdom), so these are only built in the browser. */
export function sseHandlers() {
  return [
    sse<MockSseEventMap>(`${API}/runs/:id/events`, ({ client, params, request }) => {
      const runId = Number(params.id);
      const timer = setInterval(() => simulateRunTick(runId).forEach((event) => client.send(toSse(event))), 1_500);
      request.signal.addEventListener("abort", () => clearInterval(timer));
    }),
    sse<MockSseEventMap>(`${API}/events`, ({ client, request }) => {
      const timer = setInterval(() => {
        db.runs.filter((r) => r.status === "running").forEach((r) => simulateRunTick(r.id).forEach((event) => client.send(toSse(event))));
      }, 2_000);
      request.signal.addEventListener("abort", () => clearInterval(timer));
    }),
  ];
}

export const runsHandlers = [...runHandlers, ...resultHandlers, ticketHandler];
