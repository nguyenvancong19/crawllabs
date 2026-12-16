import { describe, expect, it, vi } from "vitest";
import { NexscopeClient, NEXSCOPE_ENDPOINT, parseNexscopeResponse } from "../src/nexscope/client.ts";

const KEY = "nk-test-secret-never-log";
const sample = { code: 0, cost: "19", data: { total: 1, products: [{ offerId: "123", title: "口红", asinUrl: "https://detail.1688.com/offer/123.html", shopUrl: "https://factory.1688.com/", quantityBegin: 3 }] } };
describe("Nexscope isolated authenticated transport", () => {
  it("uses only the fixed HTTPS endpoint, POST JSON, no redirects and no cookies", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(sample)));
    const page = await new NexscopeClient(KEY, transport).search({ keyWord: "口红", pageIndex: 1, pageSize: 20 });
    expect(page.products).toHaveLength(1);
    expect(page.credits).toBe(19);
    expect(transport).toHaveBeenCalledExactlyOnceWith(NEXSCOPE_ENDPOINT, expect.objectContaining({ method: "POST", redirect: "error", headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ keyWord: "口红", pageIndex: 1, pageSize: 20, cycle: "30", searchType: 1 }) }));
  });
  it.each([401,403,429,500,302])("sanitizes HTTP %i and never automatically retries", async status => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(`secret=${KEY}`, { status }));
    const promise = new NexscopeClient(KEY, transport).search({ keyWord: "口红", pageIndex: 1, pageSize: 10 });
    await expect(promise).rejects.not.toThrow(KEY);
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("never leaks transport error bodies or upstream echoed keys", async () => {
    const transport = vi.fn<typeof fetch>().mockRejectedValue(new Error(KEY));
    await expect(new NexscopeClient(KEY, transport).search({ keyWord: "口红", pageIndex: 1, pageSize: 10 })).rejects.toThrow("NETWORK");
    transport.mockResolvedValue(new Response(JSON.stringify({ ...sample, data: { products: [{ title: KEY, unknownToken: KEY }] } })));
    expect(JSON.stringify(await new NexscopeClient(KEY, transport).search({ keyWord: "口红", pageIndex: 1, pageSize: 10 }))).not.toContain(KEY);
  });
  it("rejects invalid input before any potentially billed request", async () => {
    const transport = vi.fn<typeof fetch>();
    await expect(new NexscopeClient(KEY, transport).search({ keyWord: "lipstick", pageIndex: 1, pageSize: 10 })).rejects.toThrow("INPUT");
    expect(transport).not.toHaveBeenCalled();
  });
  it("does not silently interpret an undocumented envelope as zero results", () => {
    expect(() => parseNexscopeResponse({ code: 0, data: {} })).toThrow("SCHEMA");
    expect(() => parseNexscopeResponse({ code: 7, data: { products: [] } })).toThrow("BUSINESS");
    expect(parseNexscopeResponse({ code: 0, cost: "-1", data: { products: [] } }).credits).toBeNull();
  });
  it("does not fabricate missing shop, price or identity fields", () => {
    expect(parseNexscopeResponse({ code: 0, data: { products: [{ title: "口红" }] } }).products[0]).toEqual({ title: "口红" });
  });
  it("caps response bytes", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response("x".repeat(2 * 1024 * 1024 + 1)));
    await expect(new NexscopeClient(KEY, transport).search({ keyWord: "口红", pageIndex: 1, pageSize: 10 })).rejects.toThrow("SCHEMA");
  });
});
