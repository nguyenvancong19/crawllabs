import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { tokenFor, USERS } from "@/mocks/fixtures";
import { AuthProvider } from "../AuthProvider";
import { tokenStore } from "../token-store";

afterEach(() => { tokenStore.clear(false); });
describe("account cache isolation", () => {
  it("preserves the cache on refresh but clears it on account change and logout", () => {
    const operator = Object.values(USERS).find((user) => user.role === "operator")!;
    const admin = Object.values(USERS).find((user) => user.role === "admin")!;
    tokenStore.setFromResponse(tokenFor(operator));
    const client = new QueryClient();
    const view = render(<QueryClientProvider client={client}><AuthProvider><span>App</span></AuthProvider></QueryClientProvider>);
    client.setQueryData(["runs"], { private: "operator-history" });
    act(() => { tokenStore.setFromResponse(tokenFor(operator)); });
    expect(client.getQueryData(["runs"])).toEqual({ private: "operator-history" });
    act(() => { tokenStore.setFromResponse(tokenFor(admin)); });
    expect(client.getQueryData(["runs"])).toBeUndefined();
    client.setQueryData(["runs"], { private: "admin-history" });
    act(() => { tokenStore.clear(false); });
    expect(client.getQueryData(["runs"])).toBeUndefined();
    view.unmount();
  });
});
