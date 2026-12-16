import { describe, expect, it, vi } from "vitest";

import { createTokenStore } from "@/auth/token-store";
import { USERS, tokenFor } from "@/mocks/fixtures";

function okResponse() {
  return new Response(JSON.stringify(tokenFor(USERS["operator@example.com"]!)), { status: 200 });
}

describe("token store", () => {
  it("shares one refresh request between concurrent callers", async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    const store = createTokenStore(fetchImpl);

    const results = await Promise.all([store.refresh(), store.refresh(), store.refresh()]);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(new Set(results.map((s) => s?.accessToken)).size).toBe(1);
    expect(store.current?.user.email).toBe("operator@example.com");
  });

  it("clears the session when refresh is rejected", async () => {
    const store = createTokenStore(vi.fn(async () => new Response("{}", { status: 401 })));
    store.setFromResponse(tokenFor(USERS["viewer@example.com"]!));

    await expect(store.refresh()).resolves.toBeNull();
    expect(store.current).toBeNull();
  });

  it("notifies subscribers and never exposes the token through storage", async () => {
    const store = createTokenStore(vi.fn(async () => okResponse()));
    const seen: Array<string | undefined> = [];
    store.subscribe((session) => seen.push(session?.user.role));

    store.setFromResponse(tokenFor(USERS["admin@example.com"]!));
    store.clear();

    expect(seen).toEqual(["admin", undefined]);
    expect(Object.keys(localStorage)).toHaveLength(0);
    expect(Object.keys(sessionStorage)).toHaveLength(0);
  });
});
