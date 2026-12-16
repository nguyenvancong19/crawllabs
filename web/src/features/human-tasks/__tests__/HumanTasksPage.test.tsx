import { db } from "@/mocks/db";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { describe, expect, it, vi } from "vitest";

import type * as Novnc from "@/lib/novnc";
import { problemWith } from "@/mocks/problem";
import { renderApp } from "@/test/render";
import { server } from "@/test/server";

vi.mock("@/lib/novnc", async (importOriginal) => ({
  ...(await importOriginal<typeof Novnc>()),
  connectVnc: vi.fn(async () => ({ focus: vi.fn(), disconnect: vi.fn() })),
}));

const rows = async () => within(await screen.findByRole("table", { name: /Danh sách việc chờ người/ })).getAllByRole("row").slice(1);

describe("Human tasks inbox", () => {
  it("lists open + claimed tasks by soonest expiry with who holds them", async () => {
    renderApp("/human-tasks", { role: "operator" });
    const body = await rows();

    expect(body).toHaveLength(3);
    expect(within(body[0]!).getByText("Giải CAPTCHA")).toBeInTheDocument();
    expect(within(body[0]!).getByText("admin@example.com")).toBeInTheDocument();
    expect(within(body[0]!).getByText("Người khác đang xử lý")).toBeInTheDocument();
    expect(within(body[1]!).getByRole("button", { name: /Nhận việc/ })).toBeInTheDocument();
    expect(within(body[2]!).getByText("Xử lý: sắp có")).toBeInTheDocument();
  });

  it("decides 'mine' by user id, not by the display name", async () => {

    db.humanTasks = db.humanTasks.map((t) => (t.id === 8 ? { ...t, claimed_by: "operator@example.com", claimed_by_user_id: 1 } : t));
    renderApp("/human-tasks", { role: "operator" });
    expect(within((await rows())[0]!).getByText("Người khác đang xử lý")).toBeInTheDocument();
  });

  it("offers to continue a task the current user holds", async () => {
    db.humanTasks = db.humanTasks.map(task => task.id === 8 ? { ...task, claimed_by: "operator@example.com", claimed_by_user_id: 2 } : task);
    renderApp("/human-tasks", { role: "operator" });
    expect(within((await rows())[0]!).getByRole("button", { name: /Tiếp tục/ })).toBeInTheDocument();
  });

  it("filters by status through the URL", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/human-tasks", { role: "operator" });
    await rows();

    await user.click(screen.getByRole("combobox", { name: "Trạng thái" }));
    await user.click(await screen.findByRole("option", { name: "Xong" }));

    expect(router.state.location.search).toEqual({ status: "done" });
    expect(await screen.findByText("1688 · tài khoản phụ A")).toBeInTheDocument();
  });

  it("claims a login task and opens the remote-browser session", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/human-tasks", { role: "operator" });
    const loginRow = (await rows())[1]!;

    await user.click(within(loginRow).getByRole("button", { name: /Nhận việc/ }));

    expect(await screen.findByRole("heading", { name: "Đăng nhập 1688 · 1688 · tài khoản chính" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/human-tasks/7/session");
  });

  it("says who was faster when the task is already claimed", async () => {
    server.use(http.post("/api/v1/human-tasks/:id/claim", () =>
      problemWith(409, "ALREADY_CLAIMED", "Đã có người nhận.", { claimed_by_name: "Minh" })));
    const user = userEvent.setup();
    renderApp("/human-tasks", { role: "operator" });

    await user.click(within((await rows())[1]!).getByRole("button", { name: /Nhận việc/ }));

    expect(await screen.findByText("Việc đã được Minh nhận trước.")).toBeInTheDocument();
  });
});
