import { describe, expect, it } from "vitest";

import { rfbConstructorOf, vncWebSocketUrl } from "../novnc";

describe("vncWebSocketUrl", () => {
  const claim = { vnc_url: "/vnc/bh-01/3", vnc_token: "a+b/c=d" };

  it("uses ws on http and keeps the app host (the API proxies /vnc)", () => {
    expect(vncWebSocketUrl(claim, { protocol: "http:", host: "localhost:5180" })).toBe("ws://localhost:5180/vnc/bh-01/3?token=a%2Bb%2Fc%3Dd");
  });

  it("uses wss on https and tolerates a vnc_url without leading slash", () => {
    expect(vncWebSocketUrl({ ...claim, vnc_url: "vnc/bh-02/9" }, { protocol: "https:", host: "sourcing.example.com" }))
      .toBe("wss://sourcing.example.com/vnc/bh-02/9?token=a%2Bb%2Fc%3Dd");
  });
});

describe("rfbConstructorOf", () => {
  class FakeRfb {}

  it("accepts both ESM-style and double-wrapped CommonJS defaults", () => {
    expect(rfbConstructorOf({ default: FakeRfb })).toBe(FakeRfb);
    expect(rfbConstructorOf({ default: { __esModule: true, default: FakeRfb } })).toBe(FakeRfb);
    expect(() => rfbConstructorOf({ default: {} })).toThrow("noVNC RFB not found");
  });
});
