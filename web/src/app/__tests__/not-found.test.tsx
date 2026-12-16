import { screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { renderApp } from "@/test/render";

describe("Shared 404 page", () => {
  it.each(["/404", "/missing-page-123", "/settings/does-not-exist"])("handles %s", async path => {
    renderApp(path);
    expect(await screen.findByRole("heading", { name: "Không tìm thấy trang" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Về trang chủ" })).toHaveAttribute("href", "/");
  });
  it.each(["operator", "viewer"] as const)("denies %s access to a protected page", async role => {
    const { router } = renderApp("/settings/users", { role });
    expect(await screen.findByText("Bạn không có quyền xem trang này")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/settings/users");
  });
  it("denies viewers access to search creation", async () => {
    const { router } = renderApp("/runs/new", { role: "viewer" });
    expect(await screen.findByText("Bạn không có quyền tạo lần chạy")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/runs/new");
  });
});
