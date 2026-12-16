import { http, HttpResponse } from "msw";

import type { components } from "@/api/schema";
import type { ExportCreate, ExportListItem } from "@/api/types";

import { db, findRun, nextId, roleOf } from "./db";
import { EVIDENCE_HTML, EVIDENCE_SHOT, EVIDENCE_TEXT, evidenceMeta, SUPPLIER_HISTORY, SUPPLIERS, supplierDetail } from "./fixtures-results";
import { problem, problemWith } from "./problem";

const API = "/api/v1";
const STORAGE = "/mock-storage";
const EXPORT_READY_AFTER_MS = 2_500;

function contentUrl(id: number, kind: string, sandbox: boolean): string | null {
  if (kind === "shot" || kind === "thumb") return evidenceMeta(id).has_shot ? EVIDENCE_SHOT : null;
  if (kind === "text") return `${STORAGE}/evidence/${id}.txt`;
  if (kind === "html" && sandbox) return `data:text/html;charset=utf-8,${encodeURIComponent(EVIDENCE_HTML)}`;
  return null;
}

const readyAt = new Map<number, number>();

/** Demo result: no junk, but fewer in-area Shortlist suppliers than the customer asked for. */
const QUALITY_GATE: components["schemas"]["QualityGateOut"] = {
  verdict: "warn", snapshot_seq: 3, longlist: 44, relevant: 35, relevant_share: 35 / 44, shortlist_in_area: 8, junk: [],
  reasons: ["Shortlist trong khu vực có 8 dòng (cần ≥ 10)"],
};

/** Exports become ready a moment after creation, like the worker would. */
function exportView(item: ExportListItem): ExportListItem {
  const due = readyAt.get(item.export_id);
  if (item.status !== "pending" || due === undefined || Date.now() < due) return item;
  return { ...item, status: "ready", download_url: `https://files.example.com/exports/${item.export_id}.${item.format}?X-Amz-Expires=3600` };
}

export const evidenceHandlers = [
  http.get(`${API}/exports/:eid/download`, () => problem(501, "Chế độ demo không tạo file thật. Kết nối API và worker để xuất dữ liệu.")),
  http.get(`${API}/runs/consolidated`, () => problem(501, "Chế độ demo không tạo file thật. Kết nối API để tải file tổng hợp.")),
  http.get(`${API}/runs/excel-batch/:batchId/consolidated`, ({ params }) =>
    db.runs.some((run) => run.excel_batch?.id === params.batchId)
      ? problem(501, "Chế độ demo không tạo file thật. Kết nối API để tải file tổng hợp của đợt.")
      : problem(404, "Không tìm thấy đợt Excel này trong các lần chạy của bạn.")),
  http.get(`${API}/runs/:id/suppliers/:sid`, ({ params }) => {
    const supplier = SUPPLIERS.find((s) => s.supplier_id === Number(params.sid));
    return supplier ? HttpResponse.json(supplierDetail(supplier)) : problem(404, "Không tìm thấy nhà cung cấp.");
  }),
  http.get(`${API}/suppliers/:sid/history`, () => HttpResponse.json(SUPPLIER_HISTORY)),

  http.get(`${API}/runs/:id/quality-gate`, ({ params }) =>
    findRun(Number(params.id)) ? HttpResponse.json(QUALITY_GATE) : problem(404, "Không tìm thấy lần chạy.")),
  http.get(`${API}/runs/:id/exports`, ({ params }) => {
    const runId = Number(params.id);
    return findRun(runId) ? HttpResponse.json(db.exports.map(exportView)) : problem(404, "Không tìm thấy lần chạy.");
  }),
  http.post(`${API}/runs/:id/exports`, async ({ params, request }) => {
    const role = roleOf(request);
    if (role !== "admin" && role !== "operator") return problem(403, "Bạn không có quyền xuất file.");
    const run = findRun(Number(params.id));
    if (!run) return problem(404, "Không tìm thấy lần chạy.");
    const body = (await request.json()) as ExportCreate;
    if (QUALITY_GATE.verdict === "block" && !body.quality_override_reason) {
      return problemWith(409, "QUALITY_GATE_BLOCKED", "Kết quả chưa đạt kiểm tra chất lượng. Ghi lý do nếu vẫn cần tạo file.");
    }
    const id = nextId();
    const item: ExportListItem = {
      export_id: id, format: body.format, link_mode: body.link_mode, snapshot_seq: body.snapshot ?? run.progress.snapshot_seq ?? 1,
      status: "pending", created_at: new Date().toISOString(), created_by: "operator@example.com", download_url: null,
    };
    readyAt.set(id, Date.now() + EXPORT_READY_AFTER_MS);
    db.exports = [item, ...db.exports];
    return HttpResponse.json({ export_id: id }, { status: 202 });
  }),
  http.get(`${API}/exports/:eid`, ({ params }) => {
    const item = db.exports.find((e) => e.export_id === Number(params.eid));
    if (!item) return problem(404, "Không tìm thấy file xuất.");
    const view = exportView(item);
    return HttpResponse.json({ status: view.status, download_url: view.download_url, error: view.status === "failed" ? "Snapshot không tồn tại." : null });
  }),

  http.get(`${API}/evidence/:eid`, ({ params }) => {
    const id = Number(params.eid);
    return id > 0 ? HttpResponse.json(evidenceMeta(id)) : problem(404, "Không tìm thấy bằng chứng.");
  }),
  http.get(`${API}/evidence/:eid/content`, ({ params, request }) => {
    const url = new URL(request.url);
    const target = contentUrl(Number(params.eid), url.searchParams.get("kind") ?? "shot", url.searchParams.get("view") === "sandbox");
    if (!target) return problem(404, "Chưa có nội dung này.");
    return HttpResponse.json({ url: target, expires_at: new Date(Date.now() + 300_000).toISOString() });
  }),
  http.get(`${STORAGE}/evidence/:file`, () => HttpResponse.text(EVIDENCE_TEXT)),
];
