import { describe, expect, it } from "vitest";
import { allocateSerpSlots, sourceSerpDepth, fairSerpSlots, serpDepth, serpLimitsSchema, readSerpLimits } from "../src/serp-limits.ts";
import { planQueries } from "../src/keywords.ts";
import { pipelineCfg, targets } from "./fixtures.ts";
describe("SERP capacity", () => {
  it("enforces the documented Standard/Live maxima", () => {
    expect(serpDepth(999, "standard")).toBe(700);
    expect(serpDepth(700, "live")).toBe(200);
    expect(serpDepth(3, "standard")).toBe(10);
  });
  it("spreads slots across queries and never exceeds remaining raw capacity", () => {
    expect(fairSerpSlots(1400, 60, 700)).toBe(24);
    expect(fairSerpSlots(700, 1, 700)).toBe(700);
    expect(fairSerpSlots(7, 5, 700)).toBe(7);
    expect(fairSerpSlots(0, 5, 700)).toBe(0);
    for (let available = 1; available < 1000; available++) expect(fairSerpSlots(available, 17, 200)).toBeLessThanOrEqual(Math.min(available, 200));
  });
  it("rejects invalid limits but preserves old runs without the feature", () => {
    expect(readSerpLimits({})).toBeNull();
    expect(serpLimitsSchema.safeParse({ max_raw_urls: -1 }).success).toBe(false);
    expect(serpLimitsSchema.safeParse({ max_raw_urls: 50001 }).success).toBe(false);
    expect(serpLimitsSchema.safeParse({ depth_per_query: 701 }).success).toBe(false);
  });
  it("overrides the legacy 30-query cap per source without duplicating queries", () => {
    const input = { keywords: { ...pipelineCfg.keywords, max_queries: 30 }, targets, sources: ["bing_cn", "baidu", "alibaba1688"], extraKeywords: Array.from({ length: 150 }, (_, i) => `product ${i}`) };
    const planned = planQueries({ ...input, maxQueriesPerSource: 100 });
    for (const source of input.sources) {
      const queries = planned.filter(q => q.source === source);
      expect(queries).toHaveLength(100);
      expect(new Set(queries.map(q => q.text)).size).toBe(100);
    }
    expect(planQueries(input)).toHaveLength(90);
    expect(planQueries({ ...input, maxQueriesPerSource: 5 })).toHaveLength(15);
  });
  it("prioritizes product/brand/commercial intent and area before standalone product words", () => {
    const [query] = planQueries({ keywords: pipelineCfg.keywords, targets, sources: ["bing_cn"], extraKeywords: ["son môi"] });
    expect(query?.text).toContain("口红");
    expect(query?.text).toContain("雅诗兰黛");
    expect(query?.text).toContain("广州");
    expect(query?.origin).toBe("template");
  });
  it("does not cut Bing/Baidu at 30/100/500 when unlimited is selected, while other sources stay capped", () => {
    const input = { keywords: pipelineCfg.keywords, targets, sources: ["baidu", "bing_cn", "alibaba1688"], extraKeywords: Array.from({ length: 650 }, (_, i) => `product ${i}`), maxQueriesPerSource: 5 };
    const queries = planQueries({ ...input, unlimitedSerpQueries: true, interleaveSources: true });
    expect(queries.slice(0, 3).map(q => q.source)).toEqual(["baidu", "bing_cn", "alibaba1688"]);
    for (const source of ["baidu", "bing_cn"]) {
      const own = queries.filter(q => q.source === source);
      expect(own.length).toBeGreaterThan(500);
      expect(new Set(own.map(q => q.text)).size).toBe(own.length);
    }
    expect(queries.filter(q => q.source === "alibaba1688")).toHaveLength(5);
    expect(planQueries({ ...input, unlimitedSerpQueries: false })).toHaveLength(15);
  });
  it("uses the source's selected request depth without fair-share reduction and respects remaining capacity", () => {
    const limits = serpLimitsSchema.parse({ depth_by_source: { baidu: 500, bing_cn: 100 }, allocation: "per_query" });
    expect(sourceSerpDepth(limits, "baidu", "standard")).toBe(500);
    expect(sourceSerpDepth(limits, "bing_cn", "standard")).toBe(100);
    expect(sourceSerpDepth(limits, "baidu", "live")).toBe(200);
    expect(allocateSerpSlots(1400, 200, 700, "per_query")).toBe(700);
    expect(allocateSerpSlots(80, 200, 700, "per_query")).toBe(80);
    expect(allocateSerpSlots(1400, 60, 700)).toBe(24); // existing frozen runs
  });
});
