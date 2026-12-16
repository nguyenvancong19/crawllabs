import { readFileSync } from "node:fs";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import { qualityGate, type GateSupplier } from "../src/quality-gate.ts";
import { sourcesConfigSchema } from "../src/sources-config.ts";

const cfg = sourcesConfigSchema.parse(parse(readFileSync(new URL("../../../config/defaults/sources.yaml", import.meta.url), "utf8"))).website.serp_filter;
const supplier = (over: Partial<GateSupplier> = {}): GateSupplier => ({
  name: "广州某某贸易有限公司", supplierType: "wholesaler", inShortlist: true, regionStatus: "match", critical: false, urls: ["https://gz-a.cn/"], ...over,
});

describe("quality gate before sending to the customer", () => {
  it("passes with ≥ 10 shortlist suppliers in the area, ≥ 70% relevant and no junk", () => {
    const gate = qualityGate(Array.from({ length: 10 }, (_, i) => supplier({ name: `广州${i}贸易有限公司` })), cfg);
    expect(gate).toMatchObject({ verdict: "pass", shortlistInArea: 10, relevantShare: 1, junk: [] });
  });

  it("blocks a file with a gambling or app-store row, whatever else it contains", () => {
    const rows = [...Array.from({ length: 12 }, (_, i) => supplier({ name: `广州${i}贸易有限公司` })), supplier({ name: "明升体育", inShortlist: false }), supplier({ name: "APKPure", inShortlist: false, urls: ["https://apkpure.com/x"] })];
    const gate = qualityGate(rows, cfg);
    expect(gate.verdict).toBe("block");
    expect(gate.junk).toEqual([{ name: "明升体育", reason: "gambling" }, { name: "APKPure", reason: "blocked_app_game" }]);
  });

  it("does not call a real company junk because a job board also mentions it", () => {
    const rows = Array.from({ length: 10 }, (_, i) => supplier({ name: `广州${i}贸易有限公司`, urls: ["https://gz-a.cn/", "https://www.zhipin.com/job/1"] }));
    expect(qualityGate(rows, cfg).junk).toEqual([]);
  });

  it("warns below 10 and blocks below 5 shortlist suppliers in the area; outside ones do not count", () => {
    const seven = Array.from({ length: 7 }, (_, i) => supplier({ name: `广州${i}贸易有限公司` }));
    expect(qualityGate(seven, cfg).verdict).toBe("warn");
    const four = [...seven.slice(0, 4), supplier({ name: "深圳某某贸易有限公司", regionStatus: "outside" })];
    expect(qualityGate(four, cfg)).toMatchObject({ verdict: "block", shortlistInArea: 4 });
  });

  it("counts unrelated, brand owners and critical rows as not relevant", () => {
    const rows = [
      ...Array.from({ length: 10 }, (_, i) => supplier({ name: `广州${i}贸易有限公司` })),
      ...["unrelated", "brand_owner", "unrelated", "brand_owner", "unrelated"].map((type, i) => supplier({ name: `其他${i}`, supplierType: type, inShortlist: false })),
    ];
    const gate = qualityGate(rows, cfg);
    expect(gate.relevantShare).toBeCloseTo(10 / 15);
    expect(gate.verdict).toBe("warn");
  });
});
