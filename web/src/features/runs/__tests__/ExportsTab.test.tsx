import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { components } from "@/api/schema";
import type { ExportCreate, ExportListItem } from "@/api/types";
import { db } from "@/mocks/db";
import { ExportsTab } from "../results/ExportsTab";
import { renderComponent } from "@/test/render";
import { server } from "@/test/server";

type QualityGate = components["schemas"]["QualityGateOut"];
const blockedGate: QualityGate = {
  verdict: "block", snapshot_seq: 3, longlist: 13, relevant: 3, relevant_share: 3 / 13, shortlist_in_area: 1,
  junk: [{ name: "买球APP", reason: "gambling" }], reasons: ["1 dòng rác"],
};
const item: ExportListItem = { export_id: 99, snapshot_seq: 3, status: "ready", format: "xlsx", link_mode: "ui", created_at: "2026-10-16T00:00:00Z", created_by: null, download_url: "/api/v1/exports/99/download" };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("export actions", () => {
  it("downloads through the authenticated API and saves the returned bytes", async () => {
    let bearer: string | null = null;
    server.use(
      http.get("/api/v1/runs/12/exports", () => HttpResponse.json([item])),
      http.get("/api/v1/exports/99/download", ({ request }) => {
        bearer = request.headers.get("authorization");
        return new HttpResponse("workbook bytes", { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } });
      }),
    );
    const createObjectURL = vi.fn(() => "blob:test-export");
    class DownloadURL extends URL { static createObjectURL = createObjectURL; static revokeObjectURL = vi.fn(); }
    vi.stubGlobal("URL", DownloadURL);
    let filename = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { filename = this.download; });
    renderComponent(() => <ExportsTab runId={12} latestSeq={3} batch={db.runs.find(run => run.id === 12)?.excel_batch ?? undefined} />);
    await userEvent.click(await screen.findByRole("button", { name: /Tải XLSX/ }));
    await waitFor(() => expect(filename).toBe("sourcing-snapshot3-99.xlsx"));
    expect(bearer).toMatch(/^Bearer /);
    expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  });
  it("shows the stored error and retries the same snapshot, format and link mode", async () => {
    let retry: ExportCreate | undefined;
    server.use(
      http.get("/api/v1/runs/12/exports", () => HttpResponse.json([{ ...item, status: "failed", error: "MinIO unavailable", download_url: null }])),
      http.post("/api/v1/runs/12/exports", async ({ request }) => { retry = await request.json() as ExportCreate; return HttpResponse.json({ export_id: 100 }, { status: 202 }); }),
    );
    renderComponent(() => <ExportsTab runId={12} latestSeq={3} batch={db.runs.find(run => run.id === 12)?.excel_batch ?? undefined} />);
    expect(await screen.findByText("MinIO unavailable")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Tạo lại file #99" }));
    await waitFor(() => expect(retry).toEqual({ snapshot: 3, format: "xlsx", link_mode: "ui" }));
  });
});

describe("quality gate before export", () => {
  it("shows the checks and creates the file normally when the gate only warns", async () => {
    let body: ExportCreate | undefined;
    server.use(http.post("/api/v1/runs/12/exports", async ({ request }) => { body = await request.json() as ExportCreate; return HttpResponse.json({ export_id: 100 }, { status: 202 }); }));
    renderComponent(() => <ExportsTab runId={12} latestSeq={3} batch={db.runs.find(run => run.id === 12)?.excel_batch ?? undefined} />);
    expect(await screen.findByRole("heading", { name: "Cần xem lại trước khi gửi khách" })).toBeInTheDocument();
    expect(screen.getByText(/Shortlist trong khu vực \(cần ≥ 10\)/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Tạo file" }));
    await waitFor(() => expect(body).toEqual({ format: "xlsx", link_mode: "ui", snapshot: null }));
  });

  it("requires a reason of at least 20 characters to create a file that failed the gate", async () => {
    let body: ExportCreate | undefined;
    server.use(
      http.get("/api/v1/runs/12/quality-gate", () => HttpResponse.json(blockedGate)),
      http.post("/api/v1/runs/12/exports", async ({ request }) => { body = await request.json() as ExportCreate; return HttpResponse.json({ export_id: 100 }, { status: 202 }); }),
    );
    renderComponent(() => <ExportsTab runId={12} latestSeq={3} batch={db.runs.find(run => run.id === 12)?.excel_batch ?? undefined} />);
    expect(await screen.findByRole("heading", { name: "Chưa đạt — không gửi file này cho khách" })).toBeInTheDocument();
    expect(screen.getByText("买球APP")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Vẫn tạo file (bản nội bộ)" });
    const reason = screen.getByLabelText(/Lý do vẫn tạo file/);
    await userEvent.type(reason, "quá ngắn");
    expect(submit).toBeDisabled();
    await userEvent.type(reason, " — chỉ dùng để rà soát nội bộ");
    expect(submit).toBeEnabled();
    await userEvent.click(submit);
    await waitFor(() => expect(body?.quality_override_reason).toBe("quá ngắn — chỉ dùng để rà soát nội bộ"));
  });

  it("refetches the gate when the server refuses the export", async () => {
    let gate: QualityGate = { ...blockedGate, verdict: "warn", junk: [] };
    server.use(
      http.get("/api/v1/runs/12/quality-gate", () => HttpResponse.json(gate)),
      http.post("/api/v1/runs/12/exports", () => {
        gate = blockedGate;
        return HttpResponse.json({ type: "about:blank", title: "Error", status: 409, code: "QUALITY_GATE_BLOCKED", detail: "Chưa đạt kiểm tra chất lượng." }, { status: 409, headers: { "Content-Type": "application/problem+json" } });
      }),
    );
    renderComponent(() => <ExportsTab runId={12} latestSeq={3} batch={db.runs.find(run => run.id === 12)?.excel_batch ?? undefined} />);
    await userEvent.click(await screen.findByRole("button", { name: "Tạo file" }));
    expect(await screen.findByLabelText(/Lý do vẫn tạo file/)).toBeInTheDocument();
  });
});

describe("merged file of an Excel batch", () => {
  const batch = { id: "0f6c3d5e-8a7b-4c2d-9e1f-2a3b4c5d6e7f", name: "20 thương hiệu", row_number: 1, product: "", max_concurrent: 2 };

  it("offers the batch file on a run of the batch and downloads it through the API", async () => {
    db.runs = db.runs.map((run) => (run.id === 12 ? { ...run, excel_batch: batch } : run));
    let requested = "";
    server.use(http.get("/api/v1/runs/excel-batch/:batchId/consolidated", ({ params }) => {
      requested = String(params.batchId);
      return new HttpResponse("PK", { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } });
    }));
    const createObjectURL = vi.fn(() => "blob:batch");
    class DownloadURL extends URL { static createObjectURL = createObjectURL; static revokeObjectURL = vi.fn(); }
    vi.stubGlobal("URL", DownloadURL);
    let filename = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { filename = this.download; });

    renderComponent(() => <ExportsTab runId={12} latestSeq={3} batch={db.runs.find(run => run.id === 12)?.excel_batch ?? undefined} />);
    expect(await screen.findByRole("heading", { name: "Cả đợt “20 thương hiệu”" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Tải file tổng hợp của đợt" }));
    await waitFor(() => expect(filename).toBe("nguon-tim-duoc-20-thương-hiệu-0f6c3d5e.xlsx"));
    expect(requested).toBe(batch.id);
  });

  it("shows no batch section on a run outside a batch", async () => {
    renderComponent(() => <ExportsTab runId={12} latestSeq={3} batch={db.runs.find(run => run.id === 12)?.excel_batch ?? undefined} />);
    expect(await screen.findByRole("heading", { name: "Xuất file mới" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tải file tổng hợp của đợt" })).toBeNull();
  });
});
