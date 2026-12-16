import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { useRun } from "../detail/useRunDetail";
import { RunHeader } from "../detail/RunHeader";
import { renderApp, renderComponent } from "@/test/render";

describe("RunDetailPage", () => {
  it("shows header, live-progress region and the shortlist", async () => {
    renderApp("/runs/12");

    expect(await screen.findByRole("heading", { level: 1, name: "Estée Lauder, Lancôme · Quảng Châu · #12" })).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Tiến độ truy vấn toàn bộ lần chạy" })).toBeInTheDocument();
    expect(screen.getAllByRole("status").some((el) => el.getAttribute("aria-live") === "polite")).toBe(true);

    const table = await screen.findByRole("table", { name: "Shortlist nhà cung cấp" });
    expect(within(table).getByRole("button", { name: "广州美妆供应链有限公司" })).toBeInTheDocument();
    expect(screen.getByText(/Hiển thị 22\/22 nhà cung cấp/)).toBeInTheDocument();
  });

  it("opens the supplier sheet with score breakdown and evidence links", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/runs/12");

    await user.click(await screen.findByRole("button", { name: "广州美妆供应链有限公司" }));

    const sheet = await screen.findByRole("dialog");
    expect(router.state.location.search).toMatchObject({ supplier: 1000 });
    expect(await within(sheet).findByRole("table", { name: "Chi tiết điểm" })).toBeInTheDocument();
    const hrefs = within(sheet).getAllByRole("link", { name: /Xem bằng chứng/ }).map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(expect.arrayContaining(["/evidence/700", "/evidence/701"]));
    expect(await within(sheet).findByText(/Lancôme · Quảng Châu · #11/)).toBeInTheDocument();
  });

  it("shows each supplier's group and next step, and lists contacts with who they belong to", async () => {
    const user = userEvent.setup();
    renderApp("/runs/12");

    const table = await screen.findByRole("table", { name: "Shortlist nhà cung cấp" });
    expect(within(table).getByRole("columnheader", { name: "Nhóm / theo dõi" })).toBeInTheDocument();
    expect(within(table).getAllByLabelText("A · Tiềm năng cao, đã có liên hệ").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("Cần tìm liên hệ").length).toBeGreaterThan(0);

    await user.click(within(table).getByRole("button", { name: "广州美妆供应链有限公司" }));
    const sheet = await screen.findByRole("dialog");
    const contacts = await within(sheet).findByRole("region", { name: /Liên hệ/ });
    expect(within(contacts).getByText("Có thể của ban tổ chức")).toBeInTheDocument();
    expect(within(contacts).getAllByText("Của công ty").length).toBeGreaterThan(0);
    expect(within(sheet).getByRole("table", { name: "Độ đầy đủ liên hệ" })).toBeInTheDocument();
  });

  it("filters the list by group through the URL", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/runs/12");

    await screen.findByRole("table", { name: "Shortlist nhà cung cấp" });
    await user.click(screen.getByRole("combobox", { name: "Nhóm" }));
    await user.click(await screen.findByRole("option", { name: "B · Tiềm năng cao, cần tìm liên hệ" }));

    expect(router.state.location.search).toMatchObject({ group: "B" });
    const table = await screen.findByRole("table", { name: "Shortlist nhà cung cấp" });
    await within(table).findAllByLabelText("B · Tiềm năng cao, cần tìm liên hệ");
    expect(within(table).queryByLabelText("A · Tiềm năng cao, đã có liên hệ")).not.toBeInTheDocument();
  });

  it("loads more longlist rows with the cursor", async () => {
    const user = userEvent.setup();
    renderApp("/runs/12?tab=long");

    await screen.findByRole("table", { name: "Longlist nhà cung cấp" });
    expect(screen.getByText(/Hiển thị 44\/44 nhà cung cấp/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tải thêm" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: /Log discovery/ }));
    expect(await screen.findByText(/Hiển thị 50\/64 truy vấn/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Tải thêm" }));
    expect(await screen.findByText(/Hiển thị 64\/64 truy vấn/)).toBeInTheDocument();
  });

  it("lists suppliers outside the run's area in their own tab, with a badge", async () => {
    const user = userEvent.setup();
    renderApp("/runs/12");

    await user.click(await screen.findByRole("tab", { name: "Ngoài khu vực" }));

    const table = await screen.findByRole("table", { name: "Nhà cung cấp ngoài khu vực đã chọn" });
    expect(within(table).getAllByRole("row")).toHaveLength(5);
    expect(within(table).queryByText("Ngoài khu vực")).not.toBeInTheDocument();
    expect(screen.getByText(/Hiển thị 4\/4 nhà cung cấp/)).toBeInTheDocument();

    // Each supplier is in one list: the Longlist leaves out those proven elsewhere.
    await user.click(screen.getByRole("tab", { name: /Longlist/ }));
    const longlist = await screen.findByRole("table", { name: "Longlist nhà cung cấp" });
    expect(within(longlist).queryByText("Ngoài khu vực")).not.toBeInTheDocument();
  });

  it("limits run management and exports to admins", async () => {
    const { unmount } = renderApp("/runs/11", { role: "viewer" });
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: /Tính lại/ })).not.toBeInTheDocument();
    unmount();

    renderApp("/runs/11?tab=exports", { role: "operator" });
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("button", { name: /Tính lại/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: /Xuất file/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Lưu trữ/ })).not.toBeInTheDocument();
  });

  it("cancels an active run after confirmation", async () => {
    const user = userEvent.setup();
    renderComponent(function Header() {
      const run = useRun(13);
      return run.data ? <RunHeader run={run.data} live="disabled" /> : null;
    });

    await user.click(await screen.findByRole("button", { name: "Hủy" }));
    await user.click(await screen.findByRole("button", { name: "Hủy lần chạy" }));

    expect(await screen.findByText("Đã hủy", { selector: "span" })).toBeInTheDocument();
  });

  it("shows the failure reason of a failed run", async () => {
    renderApp("/runs/10");
    expect(await screen.findByText("Lý do dừng")).toBeInTheDocument();
  });
});
