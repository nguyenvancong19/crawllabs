import { describe, expect, it } from "vitest";

import { META } from "@/mocks/fixtures";

import { createRunSchema, defaultSources, defaultValues, parseKeywords, toRunCreate } from "../create-run-schema";

const valid = { ...defaultValues(META), product_type: "Đèn LED", city_key: "guangzhou", supplier_types: ["wholesaler"] };

describe("parseKeywords", () => {
  it("splits lines, trims, collapses spaces and dedupes case-insensitively", () => {
    expect(parseKeywords("  兰蔻  批发 \n\nLancome\r\nlancome\n兰蔻 批发")).toEqual(["兰蔻 批发", "Lancome"]);
  });
});

describe("createRunSchema", () => {
  it("accepts a complete form", () => {
    expect(createRunSchema.safeParse(valid).success).toBe(true);
  });

  it("requires brands, city, types and sources with Vietnamese messages", () => {
    const result = createRunSchema.safeParse({ ...valid, product_type: "", city_key: "", supplier_types: [], sources: [] });
    expect(result.success).toBe(false);
    const paths = result.error!.issues.map((i) => i.path.join("."));
    expect(paths).toEqual(expect.arrayContaining(["product_type", "city_key", "supplier_types", "sources"]));
    expect(result.error!.issues[0]!.message).toMatch(/Nhập|Chọn/);
  });

  it("limits the number and length of extra keywords", () => {
    const many = Array.from({ length: 31 }, (_, i) => `kw${i}`).join("\n");
    expect(createRunSchema.safeParse({ ...valid, extra_keywords: many }).success).toBe(false);
    expect(createRunSchema.safeParse({ ...valid, extra_keywords: "x".repeat(101) }).success).toBe(false);
  });
});

describe("defaults and body", () => {
  it("pre-selects enabled sources that need no account", () => {
    expect(defaultSources(META)).toEqual(["baidu", "bing_cn", "baidu_b2b"]);
    expect(defaultValues(META).city_key).toBe("");
  });

  it("sends only the chosen packs that apply to the run's city", () => {
    expect(defaultValues(META).query_packs).toEqual([]);
    expect(toRunCreate({ ...valid, query_packs: ["hangzhou", "duty_free_parallel"] }, META).query_packs).toEqual([]);
  });

  it("builds the RunCreate body and drops disabled sources", () => {
    const body = toRunCreate({ ...valid, sources: ["baidu", "amap"], extra_keywords: "a\na\nb" }, META);
    expect(body).toEqual({
      brand_keys: [], sourcing:{product_type:"Đèn LED",product_terms:[],description:""}, city_key: "guangzhou", supplier_types: ["wholesaler"], sources: ["baidu"],
      max_queries_per_source: 20, unlimited_serp_queries: false, extra_keywords: ["a", "b"], mode: "realtime", criteria: {}, config_overrides: {}, reuse_days: 14, query_packs: [], serp_limits: { max_raw_urls: 1400, depth_per_query: 100, depth_by_source: { baidu: 100, bing_cn: 100 }, allocation: "balanced", quota_basis: "unique" },
    });
  });
});

describe("SERP limits", () => {
  it("persists operator limits and rejects invalid ranges", () => {
    expect(toRunCreate({ ...valid, serp_max_raw_urls: 2500, serp_depth: 700 }, META).serp_limits).toEqual({ max_raw_urls: 2500, depth_per_query: 700, depth_by_source: { baidu: 100, bing_cn: 100 }, allocation: "balanced", quota_basis: "unique" });
    for (const serp_max_raw_urls of [0, -1, 50001, 2.5, NaN]) expect(createRunSchema.safeParse({ ...valid, serp_max_raw_urls }).success).toBe(false);
    expect(createRunSchema.safeParse({ ...valid, serp_depth: 701 }).success).toBe(false);
  });
});

it("validates the per-source query limit and includes it in the request", () => {
  for (const max_queries_per_source of [0, 501, 1.5, NaN]) expect(createRunSchema.safeParse({ ...valid, max_queries_per_source }).success).toBe(false);
  expect(toRunCreate({ ...valid, max_queries_per_source: 250 }, META).max_queries_per_source).toBe(250);
});

it("lets the operator keep deep per-query retrieval while still counting only unique URLs", () => {
  expect(toRunCreate({ ...valid, serp_allocation: "per_query", baidu_depth: 100, bing_depth: 50 }, META).serp_limits).toMatchObject({ allocation: "per_query", quota_basis: "unique", depth_by_source: { baidu: 100, bing_cn: 50 } });
});
