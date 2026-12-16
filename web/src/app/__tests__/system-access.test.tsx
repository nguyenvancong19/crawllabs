import { screen, within } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { renderApp } from "@/test/render";
import { NAV_GROUPS } from "../navigation";

describe("System navigation permissions", () => {
  it("requires admin for every system destination", () => {
    const system = NAV_GROUPS.find(g => g.label === "Hệ thống")!;
    expect(system.items).toHaveLength(7);
    expect(system.items.every(item => item.minRole === "admin")).toBe(true);
  });
  it.each(["viewer", "operator"] as const)("hides the system group for %s", async role => {
    renderApp("/runs", { role });
    const nav = await screen.findByRole("navigation", { name: "Điều hướng chính" });
    expect(within(nav).queryByText("Hệ thống")).not.toBeInTheDocument();
    expect(within(nav).queryByRole("link", { name: "Chi phí LLM" })).not.toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Lần chạy" })).toBeInTheDocument();
  });
  it("limits operator navigation to the four work areas", async () => {
    renderApp("/runs", { role: "operator" });
    const nav = await screen.findByRole("navigation", { name: "Điều hướng chính" });
    expect(within(nav).getAllByRole("link").map(link => link.getAttribute("href"))).toEqual([
      "/", "/runs", "/human-tasks", "/reference-lists",
    ]);
  });
  it("shows the system group for admins", async () => {
    renderApp("/runs", { role: "admin" });
    const nav = await screen.findByRole("navigation", { name: "Điều hướng chính" });
    expect(within(nav).getByText("Hệ thống")).toBeInTheDocument();
    expect(within(nav).getByRole("link", { name: "Chi phí LLM" })).toBeInTheDocument();
  });
  it.each(["/configs", "/usage", "/schedules", "/browser-profiles", "/settings/sources", "/settings/proxies", "/settings/users", "/settings/llm"])("blocks direct access to %s for operators", async path => {
    renderApp(path, { role: "operator" });
    expect(await screen.findByText("Bạn không có quyền xem trang này")).toBeInTheDocument();
  });
});
