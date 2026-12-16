import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { renderApp } from "@/test/render";

async function editor() {
  await userEvent.click(await screen.findByRole("button", { name: "YAML nâng cao" }));
  return (await screen.findByLabelText(/YAML · v/)) as HTMLTextAreaElement;
}

describe("ConfigsPage", () => {
  it("shares one draft between the Vietnamese form and YAML", async () => {
    const user = userEvent.setup();
    renderApp("/configs?kind=scoring", {role:"admin"});
    const input = await screen.findByLabelText("Số nhà cung cấp tối đa");
    await user.clear(input); await user.type(input, "40"); await user.tab();
    expect((await editor()).value).toContain("shortlist_size: 40");
    await user.click(screen.getByRole("button", { name: "Biểu mẫu" }));
    expect(screen.getByLabelText("Số nhà cung cấp tối đa")).toHaveValue(40);
  });

  it("lists the 9 kinds with Vietnamese labels and loads the active version as YAML", async () => {
    renderApp("/configs?kind=scoring", {role:"admin"});

    const nav = await screen.findByRole("navigation", { name: "Loại cấu hình" });
    expect(within(nav).getAllByRole("button")).toHaveLength(9);
    expect(within(nav).getByRole("button", { name: /Chấm điểm/ })).toHaveAttribute("aria-current", "page");
    expect((await editor()).value).toContain("shortlist_size: 25");
    expect(screen.getByText(/chỉ áp dụng cho lần chạy tạo sau đó/)).toBeInTheDocument();
  });

  it("validates YAML and shows errors plus the JSON-Patch diff", async () => {
    const user = userEvent.setup();
    renderApp("/configs?kind=scoring", {role:"admin"});
    const textarea = await editor();

    await user.clear(textarea);
    await user.type(textarea, "weights:{enter}  brand_match: 0.5{enter}shortlist_size: 30");
    await user.click(screen.getByRole("button", { name: "Kiểm tra" }));

    const result = await screen.findByRole("region", { name: "Kết quả kiểm tra" });
    expect(within(result).getByText(/Tổng trọng số phải bằng 1/)).toBeInTheDocument();
    expect(within(result).getByText("shortlist_size")).toBeInTheDocument();
    expect(within(result).getAllByText("Xóa").length).toBeGreaterThan(0);
  });

  it("saves a new version and activates it", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/configs?kind=keywords", {role:"admin"});
    const textarea = await editor();

    await user.type(textarea, "{enter}extra: true");
    await user.click(screen.getByRole("button", { name: "Lưu version mới" }));

    expect(await screen.findByText(/Đã lưu version v\d+ và kích hoạt/)).toBeInTheDocument();
    expect(router.state.location.search).toMatchObject({ kind: "keywords" });
    expect((await screen.findAllByText("Đang kích hoạt")).length).toBe(1);
  });

  it.each(["operator", "viewer"] as const)("denies %s access to shared configuration", async role => {
    renderApp("/configs?kind=budget", {role});
    expect(await screen.findByText("Bạn không có quyền xem trang này")).toBeInTheDocument();
    expect(screen.queryByRole("button", {name:"Lưu version mới"})).not.toBeInTheDocument();
  });
});
