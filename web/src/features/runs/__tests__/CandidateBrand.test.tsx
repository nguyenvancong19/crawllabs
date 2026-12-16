import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { SUPPLIERS } from "@/mocks/fixtures-results";
import { renderApp } from "@/test/render";
import { server } from "@/test/server";
it("shows an unverified-brand candidate in longlist without presenting a confirmed company name", async () => {
  const candidate = { ...SUPPLIERS[0]!, supplier_id: 903, name: null, legal_name: null, website: "https://candidate.1688.com/", brands: [], brand_status: "unverified", in_shortlist: false, shortlist_rank: null };
  server.use(http.get("/api/v1/runs/:id/suppliers", () => HttpResponse.json({ items: [candidate], total: 1, next_cursor: null })));
  renderApp("/runs/12?tab=long");
  expect(await screen.findByText("Chưa xác nhận brand")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "https://candidate.1688.com/" })).toBeInTheDocument();
});
