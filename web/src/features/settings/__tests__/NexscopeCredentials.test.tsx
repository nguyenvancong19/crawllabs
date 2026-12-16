import { http, HttpResponse } from "msw";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import { server } from "@/test/server";
import { renderApp } from "@/test/render";

it("saves a private Nexscope key through the dedicated endpoint and clears the input", async () => {
  let saved: unknown;
  server.use(http.put("/api/v1/sources/nexscope/credentials", async ({ request }) => {
    expect(request.url).not.toContain("nk-test-key");
    saved = await request.json();
    return new HttpResponse(null, { status: 204 });
  }));
  renderApp("/settings/sources", { role: "admin" });
  const section = await screen.findByRole("region", { name: "Khóa Nexscope riêng" });
  const key = within(section).getByLabelText("API key");
  const user = userEvent.setup();
  await user.type(key, "nk-test-key");
  await user.click(within(section).getByRole("button", { name: "Lưu khóa" }));
  await within(section).findByText("Đã lưu mã hóa. Chưa gọi API, chưa tiêu thụ credit.");
  expect(saved).toEqual({ api_key: "nk-test-key" });
  expect(key).toHaveValue("");
  expect(window.localStorage.getItem("NEXSCOPE_API_KEY")).toBeNull();
});

it("does not expose credential controls to viewers", async () => {
  renderApp("/settings/sources", { role: "viewer" });
  await screen.findByText("Bạn không có quyền xem trang này");
  expect(screen.queryByRole("region", { name: "Khóa Nexscope riêng" })).not.toBeInTheDocument();
});
