import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { QUERY_LOG } from "@/mocks/fixtures-results";
import { renderApp } from "@/test/render";
import { server } from "@/test/server";

it("shows persisted skip reasons and URLs even when the query succeeded later", async () => {
  const skipped = [
    { url: "https://captchashop.1688.com/", final_url: null, reason_code: "CAPTCHA", reason_detail: "1688 yêu cầu xác minh CAPTCHA", http_status: 200, skipped_at: "2026-10-15T04:00:00Z", profile_id: 1 },
    { url: "https://missingshop.1688.com/", final_url: null, reason_code: "HTTP_4XX", reason_detail: "Trang 1688 trả lỗi HTTP 404", http_status: 404, skipped_at: "2026-10-15T04:00:30Z", profile_id: 1 },
  ];
  server.use(http.get("/api/v1/runs/:id/queries", () => HttpResponse.json({ items: [{ ...QUERY_LOG[0], source: "alibaba1688", status: "ok", reason_code: null, reason_detail: null, skipped_urls: skipped }], total: 1, next_cursor: null })));
  renderApp("/runs/12?tab=queries");
  const section = await screen.findByRole("region", { name: "URL đã bỏ qua" });
  expect(within(section).getByText("URL đã bỏ qua (2)")).toBeInTheDocument();
  expect(within(section).getByRole("link", { name: /captchashop/ })).toHaveAttribute("href", skipped[0]!.url);
  expect(within(section).getByText("1688 yêu cầu xác minh CAPTCHA")).toBeInTheDocument();
  expect(within(section).getByText("Trang 1688 trả lỗi HTTP 404")).toBeInTheDocument();
  expect(within(section).getByText("404")).toBeInTheDocument();
});

describe("unchanged query logs", () => {
  it("does not show an empty skip section", async () => {
    renderApp("/runs/12?tab=queries");
    await screen.findByRole("table", { name: "Nhật ký truy vấn tìm kiếm" });
    expect(screen.queryByRole("region", { name: "URL đã bỏ qua" })).not.toBeInTheDocument();
  });
});
