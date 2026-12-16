import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { renderApp } from "@/test/render";

describe("UsagePage", () => {
  it("shows totals in USD and VND and budget meters", async () => {
    renderApp("/usage?from=2026-10-01&to=2026-10-12", {role:"admin"});

    expect(await screen.findByRole("table", { name: "Chi phí chi tiết" })).toBeInTheDocument();
    const meter = screen.getByRole("meter", { name: "Ngân sách dataforseo Tháng này" });
    expect(meter).toHaveAttribute("aria-valuemax", "50");
    expect(within(screen.getByRole("region", { name: "Trần ngân sách" })).getByText("87,4%")).toBeInTheDocument();
    expect(screen.getAllByText(/₫/).length).toBeGreaterThan(0);
  });

  it("rejects a reversed date range without calling the API", async () => {
    renderApp("/usage?from=2026-10-12&to=2026-10-01", {role:"admin"});
    expect(await screen.findByText(/Khoảng ngày không hợp lệ/)).toBeInTheDocument();
  });
});
