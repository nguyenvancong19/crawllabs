import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { renderApp } from "@/test/render";

describe("Proxy settings", () => {
  it("adds proxies, tests one, records Bên A's approval and uses it for website fetching", async () => {
    const user = userEvent.setup();
    renderApp("/settings/proxies", { role: "admin" });

    expect(await screen.findByRole("heading", { name: "Proxy" })).toBeInTheDocument();
    await user.click(screen.getByLabelText("Mỗi dòng một proxy"));
    await user.paste("http://user:matkhau@gz.proxy.cn:8080\ndead.proxy:3128\nkhông phải proxy");
    await user.click(screen.getByRole("button", { name: "Thêm" }));
    expect(await screen.findByText(/Đã thêm 2 proxy/)).toBeInTheDocument();
    expect(screen.getByText(/Dòng 3:/)).toBeInTheDocument();
    expect(screen.getByLabelText("Mỗi dòng một proxy")).toHaveValue("");

    const table = await screen.findByRole("table", { name: "Danh sách proxy" });
    const row = within(table).getByText("gz-1").closest("tr")!;
    expect(within(row).getByText("http://user:***@gz.proxy.cn:8080")).toBeInTheDocument();
    expect(within(row).getByRole("button", { name: "Duyệt" })).toBeDisabled();

    await user.click(within(row).getByRole("button", { name: "Thử" }));
    expect(await within(row).findByText(/IP ra 203\.0\.113\.9/)).toBeInTheDocument();
    await user.click(within(row).getByRole("button", { name: "Duyệt" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Bật proxy" });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByLabelText("Tham chiếu duyệt"), "Email chị A 22/10/2026");
    await user.click(confirm);
    expect(await within(row).findByText("Đang bật")).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Proxy"), screen.getByRole("option", { name: /^gz-1/ }));
    await user.click(screen.getByLabelText(/Luôn luôn/));
    await user.click(screen.getByRole("button", { name: "Lưu lựa chọn" }));
    expect(await screen.findByText("Đang dùng: gz-1")).toBeInTheDocument();
    await waitFor(() => expect(within(row).getByText("Dùng cho tải trang")).toBeInTheDocument());
  });

  it("shows why a proxy check failed", async () => {
    const user = userEvent.setup();
    renderApp("/settings/proxies", { role: "admin" });
    await user.type(await screen.findByLabelText("Mỗi dòng một proxy"), "dead.proxy:3128");
    await user.click(screen.getByRole("button", { name: "Thêm" }));
    const row = (await screen.findByText("gz-1")).closest("tr")!;
    await user.click(within(row).getByRole("button", { name: "Thử" }));
    expect(await within(row).findByText("Connect Timeout Error")).toBeInTheDocument();
  });
});
