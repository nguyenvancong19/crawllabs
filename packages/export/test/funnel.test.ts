import { describe, expect, it } from "vitest";

import { shortlistFunnel, type ExportSupplier } from "../src/index.ts";

const criteria = (legal: number, city: number) => ({
  type_match: { weight: 25, s: 1, points: 25, reason: "" },
  legal_verified: { weight: 20, s: legal / 20, points: legal, reason: "" },
  city_match: { weight: 10, s: city / 10, points: city, reason: "" },
  penalty: { points: 0, warning_count: 0 },
});

function supplier(id: number, extra: Partial<ExportSupplier>): ExportSupplier {
  return {
    supplierId: id, supplierKey: `k${id}`, rank: null, inShortlist: false, regionStatus: "unknown", isNew: false, supplierType: "wholesaler",
    typeReason: "", canonical: { name: `NCC ${id}` }, verification: {}, flags: [], scoreTotal: 25, breakdown: criteria(0, 0), sources: [], ...extra,
  };
}

describe("shortlist funnel", () => {
  it("counts each step and names the criteria that cost most", () => {
    const funnel = shortlistFunnel([
      supplier(1, { inShortlist: true, regionStatus: "match", scoreTotal: 55, breakdown: criteria(20, 10) }),
      supplier(2, {}),
      supplier(3, { supplierType: "brand_owner" }),
      supplier(4, { flags: [{ ruleId: "COUNTERFEIT_KW", level: "critical", message: "", claimId: null, computed: null }] }),
      supplier(5, { regionStatus: "outside" }),
    ], 40);

    expect(funnel.stages.map((s) => s.count)).toEqual([5, 4, 1, 3, 2, 1, 1]);
    expect(funnel.criteria[0]).toMatchObject({ criterion: "legal_verified", averagePoints: 10, zeroShare: 0.5 });
    expect(funnel.nearMisses).toEqual([{ name: "NCC 2", score: 25, missing: ["legal_verified", "city_match"] }]);
  });
});
