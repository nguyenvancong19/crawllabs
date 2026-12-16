import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import type * as Novnc from "@/lib/novnc";
import { db } from "@/mocks/db";
import { renderApp } from "@/test/render";
import { server } from "@/test/server";

vi.mock("@/lib/novnc", async (importOriginal) => ({
  ...(await importOriginal<typeof Novnc>()),
  connectVnc: vi.fn(async () => ({ focus: vi.fn(), disconnect: vi.fn() })),
}));

const table = () => screen.findByRole("table", { name: "Profile trình duyệt 1688" });

describe("Browser profiles", () => {
  it("denies ordinary users access to shared browser profiles", async () => {
    renderApp("/browser-profiles", {role:"operator"});
    expect(await screen.findByText("Bạn không có quyền xem trang này")).toBeInTheDocument();
    expect(screen.queryByRole("button", {name:/Thêm profile/})).not.toBeInTheDocument();
  });

  it("explains the setup steps when there is no profile yet", async () => {
    server.use(http.get("/api/v1/browser-profiles", () => HttpResponse.json([])));
    renderApp("/browser-profiles", { role: "admin" });
    expect(await screen.findByRole("heading", { name: "Chưa có profile trình duyệt nào" })).toBeInTheDocument();
    expect(screen.getByText("Đăng nhập qua trình duyệt từ xa")).toBeInTheDocument();
  });

  it("lets an admin create a profile on a host, with a display-only account label", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/browser-profiles", { role: "admin" });
    await table();

    await user.click(screen.getByRole("button", { name: /Thêm profile/ }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByLabelText(/mật khẩu/i, { selector: "input[type=password]" })).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText("Tên profile"), "1688 · phụ C");
    await user.type(within(dialog).getByLabelText("Nhãn tài khoản"), "KH-phuC");
    await user.click(within(dialog).getByRole("button", { name: "Tạo profile" }));
    expect(await within(dialog).findByText("Chọn máy chủ trình duyệt.")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("combobox", { name: "Máy chủ trình duyệt" }));
    await user.click(await screen.findByRole("option", { name: /bh-01/ }));
    await user.click(within(dialog).getByRole("button", { name: "Tạo profile" }));

    await waitFor(() => expect(db.profiles.some((p) => p.label === "1688 · phụ C")).toBe(true));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ profile: 4 }));
    expect(await screen.findByRole("heading", { name: "1688 · phụ C" })).toBeInTheDocument();
  });

  it("saves limits from the detail sheet (admin) and shows session history + cookie counts", async () => {
    const user = userEvent.setup();
    renderApp("/browser-profiles?profile=2", { role: "admin" });
    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByText("Tổng 39 cookie. Chỉ hiện số lượng, không hiện giá trị.")).toBeInTheDocument();
    expect(within(sheet).getByText("Còn đăng nhập")).toBeInTheDocument();

    const pph = within(sheet).getByLabelText("Số trang mỗi giờ");
    await user.clear(pph);
    await user.type(pph, "60");
    await user.click(within(sheet).getByRole("button", { name: "Lưu giới hạn" }));

    await waitFor(() => expect(db.profiles.find((p) => p.id === 2)?.limits.pages_per_hour).toBe(60));
  });

  it("runs check-session for admins and opens the login session from a profile", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/browser-profiles", { role: "admin" });
    const row = within(await table()).getAllByRole("row")[1]!;

    await user.click(within(row).getByRole("button", { name: "Thao tác với 1688 · tài khoản chính" }));
    await user.click(await screen.findByRole("menuitem", { name: /Kiểm phiên/ }));
    await waitFor(() => expect(db.profiles.find((p) => p.id === 1)?.session_history).toHaveLength(3));

    await user.click(within(row).getByRole("button", { name: /Đăng nhập/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/human-tasks/7/session"));
    expect(router.state.location.search).toEqual({ from: "profiles" });
    expect(db.profiles.find((p) => p.id === 1)?.running).toBe(true); // claiming starts the browser
  });

  it("offers Start only for a stopped browser and Stop only for a running one", async () => {
    const user = userEvent.setup();
    renderApp("/browser-profiles", { role: "admin" });
    const rows = within(await table()).getAllByRole("row");

    await user.click(within(rows[1]!).getByRole("button", { name: "Thao tác với 1688 · tài khoản chính" }));
    expect(await screen.findByRole("menuitem", { name: /Khởi động/ })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /Dừng/ })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(within(rows[2]!).getByRole("button", { name: "Thao tác với 1688 · tài khoản phụ A" }));
    expect(await screen.findByRole("menuitem", { name: /Dừng/ })).toBeInTheDocument();
  });

  it("lets an admin move a stopped profile to another host, but not a running one", async () => {
    const user = userEvent.setup();
    const { unmount } = renderApp("/browser-profiles?profile=2", { role: "admin" });
    const busySheet = await screen.findByRole("dialog");
    expect(await within(busySheet).findByText(/Dừng trình duyệt .* để đổi máy chủ/)).toBeInTheDocument();
    unmount();

    renderApp("/browser-profiles?profile=1", { role: "admin" });
    const sheet = await screen.findByRole("dialog");
    await user.click(await within(sheet).findByRole("combobox", { name: "Máy chủ trình duyệt của 1688 · tài khoản chính" }));
    await user.click(await screen.findByRole("option", { name: /bh-02/ }));
    await user.click(within(sheet).getByRole("button", { name: /Đổi máy chủ/ }));
    await waitFor(() => expect(db.profiles.find((p) => p.id === 1)?.host_id).toBe("bh-02"));
  });

  it("lets an admin change a host's capacity", async () => {
    const user = userEvent.setup();
    renderApp("/browser-profiles?tab=hosts", { role: "admin" });
    const input = await screen.findByLabelText("Sức chứa của bh-01");

    await user.clear(input);
    await user.type(input, "6");
    await user.click(screen.getByRole("button", { name: "Lưu" }));

    await waitFor(() => expect(db.hosts.find((h) => h.id === "bh-01")?.capacity).toBe(6));
  });

  it("shows which profile runs which query", async () => {
    renderApp("/browser-profiles?tab=running", { role: "admin" });
    const slots = await screen.findByRole("table", { name: "Profile đang chạy" });
    expect(within(slots).getByText("Đang thu thập")).toBeInTheDocument();
    expect(within(slots).getByText("雅诗兰黛 批发 广州")).toBeInTheDocument();
  });
});
