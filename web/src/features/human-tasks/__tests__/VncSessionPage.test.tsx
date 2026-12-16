import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import type * as Novnc from "@/lib/novnc";
import type { VncConnectionHandlers } from "@/lib/novnc";
import { db } from "@/mocks/db";
import { problemWith } from "@/mocks/problem";
import { renderApp } from "@/test/render";
import { server } from "@/test/server";

import { VncViewport } from "../session/VncViewport";

const sessions: Array<{ handlers: VncConnectionHandlers; disconnect: ReturnType<typeof vi.fn>; target: HTMLElement }> = [];

vi.mock("@/lib/novnc", async (importOriginal) => ({
  ...(await importOriginal<typeof Novnc>()),
  connectVnc: vi.fn(async (target: HTMLElement, _url: string, handlers: VncConnectionHandlers) => {
    const disconnect = vi.fn();
    sessions.push({ handlers, disconnect, target });
    return { focus: vi.fn(), disconnect };
  }),
}));

async function connected() {
  await waitFor(() => expect(sessions).toHaveLength(1));
  act(() => sessions[0]!.handlers.onConnect());
  expect(await screen.findByText("Đã kết nối trình duyệt từ xa.")).toBeInTheDocument();
}

describe("Remote-browser session", () => {
  afterEach(() => {
    sessions.length = 0;
  });

  it("keeps the browser open with a clear hint on a keep-open 409, then finishes", async () => {
    const user = userEvent.setup();
    const { router } = renderApp("/human-tasks/7/session", { role: "operator" });
    expect(await screen.findByRole("heading", { name: "Đăng nhập 1688 · 1688 · tài khoản chính" })).toBeInTheDocument();
    expect(screen.getByText("Việc hết hạn")).toBeInTheDocument();
    await connected();

    await user.click(screen.getByRole("button", { name: /Đã xong/ }));
    expect(await screen.findByText("Trình duyệt vẫn đang ở trang đăng nhập")).toBeInTheDocument();
    expect(sessions[0]!.disconnect).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Đã xong/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/human-tasks"));
    expect(sessions[0]!.disconnect).toHaveBeenCalled();
    expect(db.humanTasks.find((t) => t.id === 7)?.status).toBe("done");
  });

  it("shows captcha instructions and releases the task back to the queue", async () => {
    const user = userEvent.setup();
    db.humanTasks = db.humanTasks.map(task => task.id === 8 ? { ...task, claimed_by: "operator@example.com", claimed_by_user_id: 2 } : task);
    const { router } = renderApp("/human-tasks/8/session", { role: "operator" });
    expect(await screen.findByText(/tự hoàn thành bước xác minh/)).toBeInTheDocument();
    await connected();

    await user.click(screen.getByRole("button", { name: /Trả lại việc/ }));
    await user.click(await screen.findByRole("button", { name: "Trả lại" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/human-tasks"));
    expect(db.humanTasks.find((t) => t.id === 8)?.status).toBe("open");
  });

  it("shows an expired task as expired without claiming it", async () => {
    renderApp("/human-tasks/6/session", { role: "operator" });
    expect(await screen.findByText(/Việc đã hết hạn/)).toBeInTheDocument();
    expect(sessions).toHaveLength(0);
  });

  it("treats the server closing the socket after resolve as normal (no reconnect)", async () => {
    db.resolveQueues.set(7, []);
    const user = userEvent.setup();
    let claims = 0;
    server.events.on("request:start", ({ request }) => { if (request.url.endsWith("/claim")) claims += 1; });
    server.use(http.post("/api/v1/human-tasks/:id/resolve", async () => {
      act(() => sessions[0]!.handlers.onDisconnect({ clean: true })); // API closes the VNC sockets
      await new Promise((resolve) => setTimeout(resolve, 30));
      db.humanTasks = db.humanTasks.map((t) => (t.id === 7 ? { ...t, status: "done" } : t));
      return HttpResponse.json(db.humanTasks.find((t) => t.id === 7));
    }));
    const { router } = renderApp("/human-tasks/7/session", { role: "operator" });
    await connected();

    await user.click(screen.getByRole("button", { name: /Đã xong/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/human-tasks"));
    expect(sessions).toHaveLength(1);
    expect(claims).toBe(1);
    server.events.removeAllListeners();
  });

  it("reconnects with a new claim if the socket dropped while a keep-open resolve was running", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/v1/human-tasks/:id/resolve", () => {
      act(() => sessions[0]!.handlers.onDisconnect({ clean: false }));
      return problemWith(409, "CAPTCHA_DETECTED", "Còn xác minh.", { action: "keep_open" });
    }));
    renderApp("/human-tasks/7/session", { role: "operator" });
    await connected();

    await user.click(screen.getByRole("button", { name: /Đã xong/ }));
    expect(await screen.findByText("Vẫn còn bước xác minh (CAPTCHA)")).toBeInTheDocument();
    await waitFor(() => expect(sessions).toHaveLength(2));
  });

  it("keeps keystrokes inside the remote screen", async () => {
    renderApp("/human-tasks/7/session", { role: "operator" });
    await connected();
    const onKey = vi.fn();
    document.addEventListener("keydown", onKey);
    sessions[0]!.target.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true }));
    document.removeEventListener("keydown", onKey);
    expect(onKey).not.toHaveBeenCalled();
  });

  it("does not open a session for a task that is no longer open", async () => {
    db.humanTasks = db.humanTasks.map((t) => (t.id === 6 ? { ...t, expires_at: null } : t));
    renderApp("/human-tasks/6/session", { role: "operator" });
    expect(await screen.findByText(/đã được xử lý hoặc đóng ở nơi khác/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Đã xong/ })).toBeDisabled();
    expect(sessions).toHaveLength(0);
  });
});

describe("VncViewport", () => {
  it("shows a placeholder screen with a retry button when the socket cannot connect", async () => {
    const onRetry = vi.fn();
    render(<VncViewport status="unavailable" failures={4} error="Mất kết nối" title="Màn hình" attach={() => undefined} onRetry={onRetry} />);
    expect(screen.getByTestId("vnc-placeholder")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Không kết nối được trình duyệt từ xa.");
    await userEvent.click(screen.getByRole("button", { name: /Thử kết nối lại/ }));
    expect(onRetry).toHaveBeenCalled();
  });
});
