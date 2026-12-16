/** Edge branches not exercised by the ported Python suite (operator negations, validation, tie-breaks). */
import { describe, expect, it } from "vitest";

import { classify, validateClassifyConfig } from "../src/classify.ts";
import { DEFAULT_DEDUP, scoringConfigSchema, type RiskConfig } from "../src/config.ts";
import { verifySupplier } from "../src/crosscheck.ts";
import { ratio, tokenSetRatio } from "../src/fuzz.ts";
import type { Claim, RegistryInfo } from "../src/models.ts";
import { preShortlistFlags, validateRiskConfig } from "../src/risk.ts";
import { ageYears, evaluate, references, type SupplierContext } from "../src/rules.ts";
import { scoreSupplier, selectShortlist } from "../src/scoring.ts";
import { stableStringify } from "../src/snapshot.ts";
import { canonicalRecord, matchReference, supplierKey } from "../src/supplier.ts";
import { TODAY, claim, pipelineCfg, targets } from "./fixtures.ts";

const VALID_USCC = "91440101MA59TNF34Q";
const site = { group: "site:a.cn" };

function context(claims: Claim[], registry: RegistryInfo | null = null, cityKey = targets.cityKey): SupplierContext {
  return {
    claims,
    record: canonicalRecord(claims),
    verification: verifySupplier(claims, registry),
    registry,
    targets: { ...targets, cityKey },
    keywords: pipelineCfg.keywords,
    today: TODAY,
  };
}

describe("fuzz", () => {
  it("handles empty input", () => {
    expect(ratio("", "")).toBe(100);
    expect(tokenSetRatio("", "a")).toBe(0);
  });

  it("scores token sets like rapidfuzz", () => {
    expect(tokenSetRatio("a b", "b a")).toBe(100);
    expect(tokenSetRatio("a b", "a")).toBe(100);
    expect(tokenSetRatio("abc", "xyz")).toBe(0);
    expect(tokenSetRatio("x abc", "x abd")).toBeCloseTo(ratio("x abc", "x abd"));
  });
});

describe("rule operators", () => {
  const brand = claim("brands", "estee_lauder", site);
  const founded = claim("founded", "成立于2024年", site);

  it.each([
    [{ has_target_brand: false }, [], true],
    [{ has_target_brand: false }, [brand], false],
    [{ has_target_brand: true }, [brand], true],
    [{ has_claim: "brands" }, [brand], true],
    [{ has_claim: "phone" }, [brand], false],
    [{ claim_in: { field: "brands", values: ["lancome"] } }, [brand], false],
    [{ claim_matches: { field: "brands", regex: "^estee" } }, [brand], true],
    [{ uscc_checksum_invalid: false }, [claim("uscc", VALID_USCC, site)], true],
    [{ uscc_checksum_invalid: false }, [], false],
    [{ not: { has_claim: "brands" } }, [brand], false],
    [{ not: { has_claim: "phone" } }, [brand], true],
    [{ any: [{ has_claim: "phone" }] }, [brand], false],
    [{ all: [{ has_claim: "brands" }, { has_claim: "phone" }] }, [brand], false],
    [{ all: [{ has_target_brand: false }, { has_claim: "founded" }] }, [founded], true],
    [{ age_years_lt: 5 }, [founded], true],
    [{ age_years_lt: 1 }, [founded], false],
    [{ age_years_lt: 1 }, [], false],
    [{ registry_entry_missing: false }, [], false],
    [{ all_groups_kind: "site" }, [brand], true],
    [{ all_core_fields_status: "unverified" }, [brand], false],
    [{ phone_area_mismatch: false }, [claim("phone", "+8675526543210", site)], false],
    [{ uscc_region_mismatch: false }, [claim("uscc", "91350100M000100Y43", site)], false],
    [{ address_city_mismatch: false }, [claim("address", "深圳市宝安区西乡街道", site)], false],
    [{ address_region_mismatch: true }, [claim("address", "深圳市宝安区西乡街道", site)], true],
    [{ address_region_mismatch: true }, [claim("address", "广州市番禺区市桥街道", site)], false],
    [{ address_region_mismatch: true }, [claim("address", "深圳市宝安区", site), claim("address", "广州市天河区", site)], false],
    [{ address_region_mismatch: true }, [claim("address", "中山路8号", site)], false],
    [{ uscc_region_mismatch: true }, [claim("uscc", "91350100M000100Y43", site)], true],
  ] as const)("%j", (condition, claims, fires) => {
    expect(evaluate(condition, context([...claims])) !== null).toBe(fires);
  });

  it("takes the claim year mid-year when the registry has no founding date", () => {
    const known = ageYears(context([claim("founded", "since 2020", site)]));

    expect(known?.years).toBeCloseTo(6.25, 1);
    expect(known?.basis.claimId).not.toBeNull();
  });

  it("reads registry facts and an empty registry", () => {
    const registry = { found: true, uscc: VALID_USCC, regStatus: "存续", businessScope: "化妆品批发" };

    expect(evaluate({ registry_found: true }, context([], registry))).not.toBeNull();
    expect(evaluate({ registry_in: { field: "reg_status", values: ["吊销"] } }, context([], null))).toBeNull();
    expect(evaluate({ registry_scope_not_matches: "化妆品" }, context([], registry))).toBeNull();
    expect(evaluate({ verification_is: { field: "uscc", status: "conflict" } }, context([], registry))).toBeNull();
  });

  it("rejects an unknown city and a condition with several operators", () => {
    expect(() => evaluate({ phone_area_mismatch: true }, context([], null, "atlantis"))).toThrow(/Unknown city/);
    expect(() => evaluate({ a: 1, b: 2 }, context([]))).toThrow(/exactly one operator/);
  });

  it("finds operators nested under not/any", () => {
    expect(references({ not: { any: [{ in_shortlist: true }] } }, "in_shortlist")).toBe(true);
    expect(references({ has_claim: "x" }, "in_shortlist")).toBe(false);
  });
});

describe("config validation", () => {
  const rule = { id: "R", level: "warning" as const, when: { has_claim: "x" }, message: "m" };

  it("rejects duplicate ids and unknown levels", () => {
    expect(() => validateRiskConfig({ rules: [rule, rule] })).toThrow(/Duplicate/);
    expect(() => validateRiskConfig({ rules: [{ ...rule, level: "fatal" as never }] })).toThrow(/unknown level/);
  });

  it("propagates real evaluation errors from risk rules", () => {
    const broken: RiskConfig = { rules: [{ ...rule, when: { gone: true } }] };

    expect(() => preShortlistFlags(context([]), broken)).toThrow(/Unknown rule operator/);
  });

  it("rejects classify rules with an unknown label and ignores unknown LLM labels", () => {
    const cfg = pipelineCfg.classify;
    const bad = { ...cfg, rules: [{ id: "x", when: { has_claim: "x" }, label: "pirate", reason: "r", fallback: false }] };

    expect(() => validateClassifyConfig(bad)).toThrow(/unknown label/);
    expect(classify(context([]), { ...cfg, rules: [] }, { label: "pirate", reason: "r" }).source).toBe("default");
  });

  it("requires every scoring criterion and weights summing to 100", () => {
    const criteria = Object.fromEntries(
      ["type_match", "legal_verified", "brand_mention", "crosscheck_level", "years_active", "city_match"].map((n) => [
        n,
        { weight: 10 },
      ]),
    );

    expect(scoringConfigSchema.safeParse({ criteria }).success).toBe(false);
    expect(scoringConfigSchema.safeParse({ criteria: { type_match: { weight: 100 } } }).success).toBe(false);
  });
});

describe("scoring", () => {
  const { scoring, classify: classifyCfg } = pipelineCfg;
  const score = (claims: Claim[], label: string) => {
    const ctx = context(claims);
    return scoreSupplier(ctx, { label, source: "llm", reason: "" }, ctx.verification, [], scoring, classifyCfg);
  };

  it("gives half marks to a near type and none to others", () => {
    expect(score([], "wholesaler").breakdown.type_match.s).toBe(0.5);
    expect(score([], "oem").breakdown.type_match.s).toBe(0);
  });

  it("scales years linearly between the thresholds and reports unknown age", () => {
    // 2023-07-01 → 2026-10-01 = 1188 days = 3.2526 years → (3.2526 − 1) / (5 − 1)
    expect(score([claim("founded", "2023", site)], "trading").breakdown.years_active.s).toBe(0.5631);
    expect(score([], "trading").breakdown.years_active.reason).toBe("Không rõ thời gian hoạt động");
    expect(score([claim("founded", "2026", site)], "trading").breakdown.years_active.s).toBe(0);
  });

  it("subtracts warnings and clamps at zero", () => {
    const ctx = context([]);
    const flags = Array.from({ length: 3 }, () => ({ ruleId: "W", level: "warning", message: "", claimId: null, computed: {} }));

    const result = scoreSupplier(ctx, { label: "oem", source: "default", reason: "" }, ctx.verification, flags, scoring, classifyCfg);

    expect(result.penalty).toEqual({ warningCount: 3, perWarning: 10, points: 30 });
    expect(result.total).toBe(0);
  });

  it("ranks the shortlist by score then key, after exclusions", () => {
    const base = { label: "trading", levels: new Set<string>() };
    const ranks = selectShortlist(
      [
        { ...base, supplierKey: "b", total: 70 },
        { ...base, supplierKey: "a", total: 70 },
        { ...base, supplierKey: "c", total: 90 },
        { ...base, supplierKey: "low", total: 39 },
        { ...base, supplierKey: "oem", total: 99, label: "oem" },
        { ...base, supplierKey: "bad", total: 99, levels: new Set(["critical"]) },
      ],
      scoring,
    );

    expect([...ranks]).toEqual([
      ["c", 1],
      ["a", 2],
      ["b", 3],
    ]);
  });
});

describe("supplier helpers", () => {
  it("needs at least one candidate key", () => {
    expect(() => supplierKey([])).toThrow();
  });

  it("matches the reference list by USCC and 1688 shop", () => {
    const record = { uscc: VALID_USCC, "1688": { shop_id: "shop9" } };

    expect(matchReference(record, [{ kind: "uscc", normValue: VALID_USCC }], DEFAULT_DEDUP)).not.toBeNull();
    expect(matchReference(record, [{ kind: "uscc", normValue: "bad" }], DEFAULT_DEDUP)).toBeNull();
    expect(matchReference(record, [{ kind: "shop", normValue: "shop9" }], DEFAULT_DEDUP)).not.toBeNull();
  });
});

describe("stableStringify", () => {
  it("sorts keys at every level and normalises sets and maps", () => {
    const value = { b: [new Set(["y", "x"])], a: new Map([["k", 1]]), skip: undefined, n: null };

    expect(stableStringify(value)).toBe('{"a":{"k":1},"b":[["\\"x\\"","\\"y\\""]],"n":null}');
    expect(stableStringify({ z: 1, a: { d: 2, c: 3 } })).toBe(stableStringify({ a: { c: 3, d: 2 }, z: 1 }));
  });
});
