import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderApp } from "@/test/render";
import { server } from "@/test/server";

describe("RunsPage", () => {
  it("shows runs with Vietnamese status labels from /meta and links to the detail page", async () => {
    renderApp("/runs");

    const table = await screen.findByRole("table", { name: "Danh sách lần chạy" });
    const link = within(table).getByRole("link", { name: "Estée Lauder, Lancôme · Quảng Châu · #12" });
    expect(link).toHaveAttribute("href", "/runs/12");
    expect(await within(table).findByText("Có kết quả tạm")).toBeInTheDocument();
    expect(within(table).getByText("cần người")).toBeInTheDocument();
  });

  it("offers 'Tạo lần chạy' to operators but not to viewers", async () => {
    const { unmount } = renderApp("/runs", { role: "operator" });
    expect(await screen.findByRole("link", { name: "Tạo lần chạy" })).toHaveAttribute("href", "/runs/new");
    unmount();

    renderApp("/runs", { role: "viewer" });
    await screen.findByRole("table", { name: "Danh sách lần chạy" });
    expect(screen.queryByRole("link", { name: "Tạo lần chạy" })).not.toBeInTheDocument();
  });

  it("shows the empty state", async () => {
    server.use(http.get("/api/v1/runs", () => HttpResponse.json({ items: [], next_cursor: null, total: 0 })));
    renderApp("/runs");

    expect(await screen.findByText("Chưa có lần chạy nào")).toBeInTheDocument();
  });

  it("shows a retryable error state", async () => {
    server.use(http.get("/api/v1/runs", () => HttpResponse.json({ title: "x", status: 501 }, { status: 501 })));
    renderApp("/runs");

    expect(await screen.findByRole("alert")).toHaveTextContent("Không tải được dữ liệu");
    expect(screen.getByRole("button", { name: "Thử lại" })).toBeInTheDocument();
  });
});

describe("one file for several runs", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("downloads the merged file of the runs picked in the list", async () => {
    let requested = "";
    server.use(http.get("/api/v1/runs/consolidated", ({ request }) => {
      requested = new URL(request.url).searchParams.get("run_ids") ?? "";
      return new HttpResponse("PK", { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } });
    }));
    class DownloadURL extends URL { static createObjectURL = vi.fn(() => "blob:runs"); static revokeObjectURL = vi.fn(); }
    vi.stubGlobal("URL", DownloadURL);
    let filename = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { filename = this.download; });

    renderApp("/runs");
    const boxes = await screen.findAllByRole("checkbox", { name: /để xuất chung/ });
    expect(screen.queryByRole("button", { name: "Xuất file tổng hợp" })).toBeNull();
    await userEvent.click(boxes[1]!);
    await userEvent.click(boxes[0]!);
    expect(screen.getByText("Đã chọn 2 lần chạy")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Xuất file tổng hợp" }));

    await waitFor(() => expect(filename).toMatch(/^nguon-tim-duoc-run-\d+-\d+\.xlsx$/));
    const ids = requested.split(",").map(Number);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBeLessThan(ids[1]!);
    await userEvent.click(screen.getByRole("button", { name: "Bỏ chọn" }));
    expect(screen.queryByText(/Đã chọn/)).toBeNull();
  });
});

