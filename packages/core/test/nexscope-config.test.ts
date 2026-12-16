import { expect, it } from "vitest";
import { limitNexscopeQueries, nexscopeOptions, nexscopeSecretName } from "../src/nexscope-config.ts";
import { sourcesConfigSchema } from "../src/sources-config.ts";
it("leaves existing SERP/browser runs opted out", () => {
  expect(nexscopeOptions({ serp_limits: { max_raw_urls: 600 } })).toBeNull();
  expect(sourcesConfigSchema.parse({}).baidu.provider).toBe("dataforseo");
});
it("has bounded independent limits and rejects injection of credentials or endpoints", () => {
  expect(nexscopeOptions({ alibaba1688_api: { provider: "nexscope" } })).toMatchObject({ max_queries: 3, max_shops_per_query: 30, enrich: true });
  for (const extra of [{ endpoint: "http://localhost" }, { api_key: "secret" }, { max_queries: 0 }, { page_size: 101 }]) {
    expect(() => nexscopeOptions({ alibaba1688_api: { provider: "nexscope", ...extra } })).toThrow();
  }
  expect(nexscopeSecretName(1)).not.toBe(nexscopeSecretName(2));
});

it("caps only Nexscope queries and preserves all other sources", () => {
  const queries = ["alibaba1688", "bing_cn", "alibaba1688", "baidu", "alibaba1688"].map((source, index) => ({ source, index }));
  expect(limitNexscopeQueries(queries, { alibaba1688_api: { provider: "nexscope", max_queries: 2 } }).map(q => q.index)).toEqual([0, 1, 2, 3]);
  expect(limitNexscopeQueries(queries, {})).toEqual(queries);
});
it("accepts old credit settings without requiring them for new runs", () => {
  const next = nexscopeOptions({ alibaba1688_api: { provider: "nexscope" } })!;
  expect(next.max_credits).toBeUndefined();
  expect(next.max_requests).toBeUndefined();
  expect(nexscopeOptions({ alibaba1688_api: { provider: "nexscope", max_credits: 75, max_requests: 1 } })?.max_queries).toBe(3);
});
