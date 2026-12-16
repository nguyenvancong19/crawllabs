import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { ExcelBatchPanel } from "../ExcelBatchPanel";
import { renderComponent } from "@/test/render";
import { server } from "@/test/server";

const row = { row_number: 2, brand: "Lancome", product: "son môi", city: "4401", supplier_types: "wholesaler", sources: "baidu;bing_cn" };
describe("Excel batch upload", () => {
  it("previews before creating and sends each row with its own per-run limits", async () => {
    let submitted: unknown;
    let key: string | null = null;
    server.use(
      http.post("/api/v1/runs/excel-preview", () => HttpResponse.json({ rows: [{ row, errors: [], run: { supplier_types: ["wholesaler"], sources: ["baidu", "bing_cn"] } }], errors: [] })),
      http.post("/api/v1/runs/excel-batch", async ({ request }) => {
        submitted = await request.json(); key = request.headers.get("idempotency-key");
        return HttpResponse.json({ batch_id: "1ce9f0df-7096-49bc-951e-9600e9dd9974", name: "input.xlsx", run_ids: [201] });
      }),
    );
    const user = userEvent.setup(); renderComponent(ExcelBatchPanel);
    await user.upload(await screen.findByLabelText("Chọn file Excel"), new File(["xlsx"], "input.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    expect(await screen.findByText("Hợp lệ")).toBeInTheDocument();
    expect(submitted).toBeUndefined();
    expect(screen.queryByRole("link", { name: "Tải Excel mẫu" })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Không giới hạn số truy vấn Baidu/Bing CN cho mỗi bộ" })).toBeChecked();
    expect(screen.getByLabelText("Truy vấn tối đa / nguồn / bộ")).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("Baidu: URL / truy vấn SERP / bộ"), "50");
    await user.selectOptions(screen.getByLabelText("Bing CN: URL / truy vấn SERP / bộ"), "200");
    await user.clear(screen.getByLabelText("Số bộ tìm kiếm đồng thời"));
    await user.type(screen.getByLabelText("Số bộ tìm kiếm đồng thời"), "2");
    await user.click(screen.getByRole("button", { name: "Tạo đợt và bắt đầu chạy" }));
    // Paid runs start only after the operator confirms the cost summary.
    expect(submitted).toBeUndefined();
    expect(await screen.findByRole("alertdialog", { name: "Tạo 1 lần chạy?" })).toHaveTextContent("Baidu 50, Bing 200 kết quả/truy vấn");
    await user.click(screen.getByRole("button", { name: "Tạo và chạy" }));
    await waitFor(() => expect(submitted).toMatchObject({ rows: [row], max_concurrent: 2, max_queries_per_source: 100, max_raw_urls: 1400, depth_per_query: 100, baidu_depth: 50, bing_depth: 200, unlimited_serp_queries: true, allocation: "balanced" }));
    expect(key).toMatch(/^[\da-f-]{36}$/);
  });
  it("uploads 1688 rows and keeps their query limit editable with unlimited SERP enabled", async () => {
    const input = { ...row, sources: "1688" };
    let submitted: unknown;
    server.use(
      http.post("/api/v1/runs/excel-preview", () => HttpResponse.json({ rows: [{ row: input, errors: [], run: { supplier_types: ["wholesaler"], sources: ["alibaba1688"] } }], errors: [] })),
      http.post("/api/v1/runs/excel-batch", async ({ request }) => {
        submitted = await request.json();
        return HttpResponse.json({ batch_id: "1ce9f0df-7096-49bc-951e-9600e9dd9974", name: "1688.xlsx", run_ids: [202] });
      }),
    );
    const user = userEvent.setup(); renderComponent(ExcelBatchPanel);
    await user.upload(await screen.findByLabelText("Chọn file Excel"), new File(["xlsx"], "1688.xlsx"));
    expect(await screen.findByText("Hợp lệ")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("CAPTCHA");
    const limit = screen.getByLabelText("Truy vấn tối đa / nguồn / bộ");
    expect(limit).toBeEnabled();
    await user.clear(limit); await user.type(limit, "15");
    await user.click(screen.getByRole("button", { name: "Tạo đợt và bắt đầu chạy" }));
    // Creating a batch is paid: it asks for confirmation first.
    await user.click(await screen.findByRole("button", { name: "Tạo và chạy" }));
    await waitFor(() => expect(submitted).toMatchObject({ rows: [input], max_queries_per_source: 15, unlimited_serp_queries: true, max_concurrent: 1 }));
  });
  it("shows row errors and prevents creating a paid run", async () => {
    server.use(http.post("/api/v1/runs/excel-preview", () => HttpResponse.json({ rows: [{ row, errors: ["Khu vực không hợp lệ"], run: null }], errors: [] })));
    const user = userEvent.setup(); renderComponent(ExcelBatchPanel);
    await user.upload(await screen.findByLabelText("Chọn file Excel"), new File(["xlsx"], "bad.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    expect(await screen.findByText("Khu vực không hợp lệ")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tạo đợt và bắt đầu chạy" })).toBeDisabled();
  });
});
