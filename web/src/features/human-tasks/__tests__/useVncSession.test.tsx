import { act, renderHook, waitFor } from "@testing-library/react";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { tokenStore } from "@/auth/token-store";
import type * as Novnc from "@/lib/novnc";
import type { VncConnectionHandlers } from "@/lib/novnc";
import { tokenFor, USERS } from "@/mocks/fixtures";
import { problemWith } from "@/mocks/problem";
import { server } from "@/test/server";

import { useVncSession } from "../session/useVncSession";
import { claimTask } from "../useHumanTasks";

/** Stand-in for noVNC's RFB: records each connection so tests can open/drop it. */
interface FakeConnection {
  url: string;
  handlers: VncConnectionHandlers;
  disconnect: ReturnType<typeof vi.fn>;
}

const connections: FakeConnection[] = [];

vi.mock("@/lib/novnc", async (importOriginal) => {
  const actual = await importOriginal<typeof Novnc>();
  return {
    ...actual,
    connectVnc: vi.fn(async (_target: HTMLElement, url: string, handlers: VncConnectionHandlers) => {
      const connection = { url, handlers, disconnect: vi.fn() };
      connections.push(connection);
      return { focus: vi.fn(), disconnect: connection.disconnect };
    }),
  };
});

const claim = () => claimTask(7);
const latest = () => connections[connections.length - 1]!;
const tokenOf = (url: string) => new URL(url).searchParams.get("token");

function setup(enabled = true, maxFailures = 3) {
  const view = renderHook((props: { enabled: boolean }) =>
    useVncSession({ claim, enabled: props.enabled, maxFailures, retryDelay: () => 0 }), { initialProps: { enabled } });
  act(() => view.result.current.attach(document.createElement("div")));
  return view;
}

describe("useVncSession", () => {
  beforeEach(() => {
    tokenStore.setFromResponse(tokenFor(USERS["operator@example.com"]!));
  });
  afterEach(() => {
    connections.length = 0;
  });

  it("claims a token, opens the socket on the same host and reports connected", async () => {
    const { result } = setup();

    await waitFor(() => expect(connections).toHaveLength(1));
    expect(latest().url).toMatch(/^ws:\/\/localhost(:\d+)?\/vnc\/bh-01\/1\?token=[0-9a-f]{48}$/);
    expect(result.current.claim?.browser_profile_id).toBe(1);

    act(() => latest().handlers.onConnect());
    expect(result.current.status).toBe("connected");
  });

  it("re-claims a fresh single-use token and reconnects after a drop", async () => {
    const { result } = setup();
    await waitFor(() => expect(connections).toHaveLength(1));
    act(() => latest().handlers.onConnect());
    const firstToken = tokenOf(latest().url);

    act(() => latest().handlers.onDisconnect({ clean: false }));
    expect(result.current.status).toBe("reconnecting");

    await waitFor(() => expect(connections).toHaveLength(2));
    expect(tokenOf(latest().url)).not.toBe(firstToken);
    act(() => latest().handlers.onConnect());
    expect(result.current.status).toBe("connected");
    expect(result.current.failures).toBe(0);
  });

  it("gives up as unavailable after repeated failures, and retry() starts over", async () => {
    const { result } = setup(true, 2);
    await waitFor(() => expect(connections).toHaveLength(1));
    act(() => latest().handlers.onDisconnect({ clean: false }));
    await waitFor(() => expect(connections).toHaveLength(2));
    act(() => latest().handlers.onDisconnect({ clean: false, reason: "ws closed" }));

    expect(result.current.status).toBe("unavailable");
    expect(result.current.error).toContain("ws closed");

    act(() => result.current.retry());
    await waitFor(() => expect(connections).toHaveLength(3));
    expect(result.current.failures).toBe(0);
  });

  it("stops without retrying when someone else holds the task", async () => {
    server.use(http.post("/api/v1/human-tasks/:id/claim", () =>
      problemWith(409, "ALREADY_CLAIMED", "Đã có người nhận.", { claimed_by_name: "Lan" })));
    const { result } = setup();

    await waitFor(() => expect(result.current.status).toBe("failed"));
    expect(result.current.error).toBe("Việc này đang được Lan xử lý.");
    expect(connections).toHaveLength(0);
  });

  it("disconnects and ends when disabled (task resolved / released / expired)", async () => {
    let claims = 0;
    server.events.on("request:start", ({ request }) => { if (request.url.endsWith("/claim")) claims += 1; });
    const { result, rerender } = setup();
    await waitFor(() => expect(connections).toHaveLength(1));
    act(() => latest().handlers.onConnect());

    rerender({ enabled: false });

    expect(latest().disconnect).toHaveBeenCalled();
    expect(result.current.status).toBe("ended");
    act(() => latest().handlers.onDisconnect({ clean: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(connections).toHaveLength(1);
    expect(claims).toBe(1);
    server.events.removeAllListeners();
  });

  it("hold(): a server close during resolve/release ends quietly; resume() reconnects with a new claim", async () => {
    const { result } = setup();
    await waitFor(() => expect(connections).toHaveLength(1));
    act(() => latest().handlers.onConnect());

    act(() => result.current.hold());
    act(() => latest().handlers.onDisconnect({ clean: true }));
    expect(result.current.status).toBe("ended");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(connections).toHaveLength(1);

    act(() => result.current.resume());
    await waitFor(() => expect(connections).toHaveLength(2));
    expect(result.current.failures).toBe(0);
  });

  it("resume() without a drop keeps the live connection", async () => {
    const { result } = setup();
    await waitFor(() => expect(connections).toHaveLength(1));
    act(() => latest().handlers.onConnect());
    act(() => result.current.hold());
    act(() => result.current.resume());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(connections).toHaveLength(1);
    expect(result.current.status).toBe("connected");
  });

  it("returns a fresh token on every claim for the same user", async () => {
    const first = await claimTask(7);
    const second = await claimTask(7);
    expect(second.vnc_token).not.toBe(first.vnc_token);
    expect(second.task_id).toBe(7);
  });
});
