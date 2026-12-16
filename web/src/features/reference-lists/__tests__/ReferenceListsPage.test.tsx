import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { renderApp } from "@/test/render";

describe("ReferenceListsPage", () => {
  it("explains that 'Mới' stays empty until a list exists, then uploads and activates one", async () => {
    let uploaded = false;
    server.use(
      http.get("/api/v1/reference-lists", () => HttpResponse.json(uploaded ? [{id:1,label:"Khách tháng 10",item_count:1,is_active:true,created_at:"2026-10-01T00:00:00Z"}] : [])),
      http.get("/api/v1/reference-lists/1/items", () => HttpResponse.json({
        items: [{ id: 1, kind: "name", raw_value: "广州某某贸易有限公司", norm_value: "广州某某贸易有限公司" }], total: 1, next_cursor: null,
      })),
      http.post("/api/v1/reference-lists", ({request}) => {
        expect(request.headers.get("content-type")).toContain("multipart/form-data");
        uploaded = true;
        return HttpResponse.json({list_id:1,item_count:1,skipped_rows:[]},{status:201});
      }),
    );
    const user = userEvent.setup();
    renderApp("/reference-lists", {role:"operator"});

    expect(await screen.findByText("Chưa có danh sách nào")).toBeInTheDocument();
    await user.upload(screen.getByLabelText("File CSV / XLSX"), new File(["Tên công ty,SĐT\n广州某某贸易有限公司,020-87654321\n"], "khach.csv", { type: "text/csv" }));
    await user.type(screen.getByLabelText("Tên danh sách"), "Khách tháng 10");
    await user.click(screen.getByRole("button", { name: "Tải lên" }));

    expect(await screen.findByText("Đã lưu 1 giá trị đối chiếu.")).toBeInTheDocument();
    const table = await screen.findByRole("table", { name: "Danh sách đối chiếu đã tải" });
    expect(within(table).getByText("Khách tháng 10")).toBeInTheDocument();
    expect(within(table).getByText("Đang dùng")).toBeInTheDocument();
    await user.click(within(table).getByRole("button", { name: "Khách tháng 10" }));
    expect(await screen.findByText("广州某某贸易有限公司")).toBeInTheDocument();
  }, 15000);

  it("refuses files that are not CSV or XLSX before uploading", async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderApp("/reference-lists", {role:"operator"});
    await user.upload(await screen.findByLabelText("File CSV / XLSX"), new File(["x"], "list.txt", { type: "text/plain" }));
    await user.click(screen.getByRole("button", { name: "Tải lên" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Chọn file .csv hoặc .xlsx.");
  });

  it("denies shared reference lists to viewers", async () => {
    renderApp("/reference-lists", { role: "viewer" });
    expect(await screen.findByText("Bạn không có quyền xem trang này")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tải lên" })).not.toBeInTheDocument();
  });
});
