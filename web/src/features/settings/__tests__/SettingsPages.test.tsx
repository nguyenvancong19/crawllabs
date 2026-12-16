import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { renderApp } from "@/test/render";

describe("LLM settings", () => {
  it("sets a key through a password field and never shows it again", async () => {
    const user = userEvent.setup();
    renderApp("/settings/llm", { role: "admin" });

    const card = (await screen.findByRole("heading", { name: "OpenAI" })).closest("li")!;
    expect(within(card).getByText("Chưa có key")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: /Đặt key/ }));
    const input = await screen.findByLabelText("API key");
    expect(input).toHaveAttribute("type", "password");
    await user.type(input, "sk-test-123456");
    await user.click(screen.getByRole("button", { name: "Lưu key" }));

    expect(await within(card).findByText("Đã có key")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("sk-test-123456")).not.toBeInTheDocument();
  });

  it("tests a model and announces the result", async () => {
    const user = userEvent.setup();
    renderApp("/settings/llm", { role: "admin" });
    const card = (await screen.findByRole("heading", { name: "Anthropic" })).closest("li")!;

    await user.type(within(card).getByLabelText("Thử gọi model"), "claude-haiku-4-5");
    await user.click(within(card).getByRole("button", { name: "Thử" }));

    expect(await within(card).findByText(/Kết nối tốt · 412 ms/)).toBeInTheDocument();
  });

  it("is admin-only", async () => {
    renderApp("/settings/llm", { role: "operator" });
    expect(await screen.findByText("Bạn không có quyền xem trang này")).toBeInTheDocument();
  });
});

describe("Sources settings", () => {
  it("shows circuit states and hides credentials from non-admins", async () => {
    renderApp("/settings/sources", { role: "viewer" });
    expect(await screen.findByText("Bạn không có quyền xem trang này")).toBeInTheDocument();
    expect(screen.queryByLabelText("API password")).not.toBeInTheDocument();
  });

  it("saves DataForSEO credentials and clears the password field", async () => {
    const user = userEvent.setup();
    renderApp("/settings/sources", { role: "admin" });

    await user.type(await screen.findByLabelText("API login"), "ops@example.com");
    await user.type(screen.getByLabelText("API password"), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Lưu tài khoản" }));

    expect(await screen.findByText("Đã cấu hình")).toBeInTheDocument();
    expect(screen.getByLabelText("API password")).toHaveValue("");
  });
});

describe("Users", () => {
  it("requires a 12-character password when creating a user", async () => {
    const user = userEvent.setup();
    renderApp("/settings/users", { role: "admin" });

    await user.click(await screen.findByRole("button", { name: /Thêm người dùng/ }));
    await user.type(screen.getByLabelText("Email"), "new@example.com");
    await user.type(screen.getByLabelText("Mật khẩu (≥ 12 ký tự)"), "short");
    await user.click(screen.getByRole("button", { name: "Tạo" }));
    expect(await screen.findByText("Mật khẩu tối thiểu 12 ký tự.")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Mật khẩu (≥ 12 ký tự)"), "-and-long-enough");
    await user.click(screen.getByRole("button", { name: "Tạo" }));
    expect(await screen.findByRole("cell", { name: "new@example.com" })).toBeInTheDocument();
  });

  it("does not let admins demote or lock themselves", async () => {
    renderApp("/settings/users", { role: "admin" });
    expect(await screen.findByRole("switch", { name: "Kích hoạt tài khoản admin@example.com" })).toBeDisabled();
  });
});
