import { describe, expect, it } from "vitest";

import { completionRatio, isActiveRun, querySegments, usdToVnd } from "../progress";

const counts = (over: Partial<Record<"total" | "ok" | "error" | "blocked" | "waiting" | "pending", number>>) => ({
  total: 0, ok: 0, error: 0, blocked: 0, waiting: 0, pending: 0, ...over,
});

describe("querySegments", () => {
  it("derives the in-flight remainder as 'running' and keeps percentages ≤ 100", () => {
    const segments = querySegments(counts({ total: 90, ok: 61, error: 1, blocked: 2, waiting: 2, pending: 20 }));
    const byKey = Object.fromEntries(segments.map((s) => [s.key, s]));

    expect(byKey.running!.value).toBe(4);
    expect(byKey.ok!.percent).toBeCloseTo(67.7, 1);
    expect(segments.reduce((sum, s) => sum + s.percent, 0)).toBeLessThanOrEqual(100);
  });

  it("returns zero-width segments for an empty run", () => {
    expect(querySegments(counts({})).every((s) => s.percent === 0 && s.value === 0)).toBe(true);
  });

  it("never lets inconsistent counts overflow the bar", () => {
    const segments = querySegments(counts({ total: 5, ok: 8, pending: 4 }));
    expect(segments.find((s) => s.key === "running")!.value).toBe(0);
    expect(segments.reduce((sum, s) => sum + s.percent, 0)).toBeLessThanOrEqual(100);
  });

  it("treats negative or NaN counts as zero", () => {
    const segments = querySegments(counts({ total: 10, ok: -3, error: Number.NaN, pending: 10 }));
    expect(segments.find((s) => s.key === "ok")!.value).toBe(0);
    expect(segments.find((s) => s.key === "pending")!.percent).toBe(100);
  });
});

describe("completionRatio", () => {
  it("counts only final query outcomes, independently of partial URL work", () => {
    expect(completionRatio({ ...counts({ total: 4, ok: 1, pending: 1, waiting: 1 }), skipped: 1, partial: 0.5 })).toBe(0.5);
    expect(completionRatio({ ...counts({ total: 4, ok: 1, pending: 1, waiting: 1 }), skipped: 1, partial: 1 })).toBe(0.5);
  });

  it("counts skipped queries as concluded and keeps waiting queries unfinished", () => {
    expect(completionRatio({ ...counts({ total: 2, ok: 1 }), skipped: 1 })).toBe(1);
    expect(completionRatio({ ...counts({ total: 2, waiting: 2 }), partial: 0.5 })).toBe(0);
  });
  it("counts ok, error and blocked as finished", () => {
    expect(completionRatio(counts({ total: 10, ok: 5, error: 1, blocked: 2, pending: 2 }))).toBe(0.8);
  });

  it("is 0 without queries and capped at 1", () => {
    expect(completionRatio(counts({}))).toBe(0);
    expect(completionRatio(counts({ total: 2, ok: 5 }))).toBe(1);
  });
});

describe("usdToVnd / isActiveRun", () => {
  it("converts with the meta rate and returns null without one", () => {
    expect(usdToVnd(0.5, 26_000)).toBe(13_000);
    expect(usdToVnd(0.5, undefined)).toBeNull();
  });

  it("knows which statuses are still active", () => {
    expect(isActiveRun("running")).toBe(true);
    expect(isActiveRun("completed")).toBe(false);
  });
});

it("does not display an unknown Apify fee as a free run",async()=>{
 const {runCostLabel}=await import("../progress");
 expect(runCostLabel({cost_usd:0,apify_cost:{known_usd:0,pending_runs:1,unavailable_runs:0,reused_runs:0}})).toBe("Chưa đủ dữ liệu phí");
 expect(runCostLabel({cost_usd:.505,apify_cost:{known_usd:.505,pending_runs:0,unavailable_runs:0,reused_runs:0}})).toContain("0.505");
 expect(runCostLabel({cost_usd:.505,apify_cost:{known_usd:.505,pending_runs:0,unavailable_runs:1,reused_runs:0}})).toContain("tạm tính");
 expect(runCostLabel({cost_usd:0,apify_cost:{known_usd:0,pending_runs:0,unavailable_runs:0,reused_runs:1}})).not.toContain("Chưa đủ");
});
