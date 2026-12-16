import { describe, expect, it } from "vitest";

import { classify, validateClassifyConfig } from "../src/classify.ts";
import type { Condition } from "../src/config.ts";
import { verifySupplier } from "../src/crosscheck.ts";
import type { Claim, RegistryInfo } from "../src/models.ts";
import { postShortlistFlags, preShortlistFlags, validateRiskConfig } from "../src/risk.ts";
import { evaluate, validateCondition, type SupplierContext } from "../src/rules.ts";
import { canonicalRecord } from "../src/supplier.ts";
import { TODAY, claim, pipelineCfg, targets } from "./fixtures.ts";

const VALID_USCC = "91440101MA59TNF34Q"; // region 440101 = Guangzhou
const { risk } = pipelineCfg;

function context(claims: Claim[], registry: RegistryInfo | null = null, inShortlist: boolean | null = null): SupplierContext {
  return {
    claims,
    record: canonicalRecord(claims),
    verification: verifySupplier(claims, registry),
    registry,
    targets,
    keywords: pipelineCfg.keywords,
    today: TODAY,
    inShortlist,
  };
}

function flagIds(ctx: SupplierContext): Set<string> {
  return new Set([...preShortlistFlags(ctx, risk), ...postShortlistFlags(ctx, risk)].map((f) => f.ruleId));
}

describe("rule DSL", () => {
  it("accepts the default configs", () => {
    expect(() => validateClassifyConfig(pipelineCfg.classify)).not.toThrow();
    expect(() => validateRiskConfig(risk)).not.toThrow();
  });

  it.each<Condition>([{ eval: "1" }, { all: [{ nope: 1 }] }, { a: 1, b: 2 }])(
    "rejects unknown or malformed condition %j",
    (condition) => {
      expect(() => validateCondition(condition)).toThrow(/operator/);
    },
  );

  it.each(["(?<=x)y", "(unclosed"])("rejects unsafe or invalid regex %s", (pattern) => {
    expect(() => validateCondition({ text_matches: pattern })).toThrow(/regex/);
  });

  it("runs a catastrophic pattern in linear time", () => {
    const ctx = context([claim("note", `${"a".repeat(50_000)}b`, { group: "site:a.cn" })]);

    expect(evaluate({ text_matches: "(a+)+$" }, ctx)).toBeNull();
  });

  it("rejects an unknown operator at runtime", () => {
    expect(() => evaluate({ removed_op: true }, context([]))).toThrow(/Unknown rule operator/);
  });
});

describe("risk flags", () => {
  const cases: [string, Claim[], RegistryInfo | null][] = [
    ["COUNTERFEIT_KW", [claim("wholesale_signals", "正品原单 A货 批发", { group: "site:a.cn" })], null],
    ["REG_REVOKED", [], { found: true, uscc: VALID_USCC, regStatus: "吊销" }],
    ["USCC_INVALID", [claim("uscc", "91350100M000100Y44", { group: "site:a.cn" })], null],
    ["NO_LEGAL_ENTITY", [], { found: false }],
    ["YOUNG_COMPANY", [], { found: true, uscc: VALID_USCC, foundedDate: "2026-03-01" }],
    ["SCOPE_NO_COSMETICS", [], { found: true, uscc: VALID_USCC, businessScope: "电子产品销售" }],
    [
      "PHONE_CONFLICT",
      [claim("phone", "+862011111111", { group: "site:a.cn" }), claim("phone", "+862022222222", { group: "dir:1" })],
      null,
    ],
    [
      "ADDRESS_CONFLICT",
      [
        claim("address", "广州市越秀区解放南路8号", { group: "site:a.cn" }),
        claim("address", "深圳市南山区科技路1号", { group: "dir:1" }),
      ],
      null,
    ],
    ["SOCIAL_ONLY", [claim("legal_name", "某某", { group: "social:red:u1", sourceType: "manual_social" })], null],
    ["SINGLE_SOURCE", [claim("legal_name", "某某贸易有限公司", { group: "site:a.cn" })], null],
    ["OUT_OF_CITY", [claim("phone", "+8675526543210", { group: "site:a.cn" })], null],
    ["OUT_OF_CITY", [claim("address", "深圳市宝安区西乡街道", { group: "site:a.cn" })], null],
    ["OUT_OF_CITY", [claim("uscc", "91350100M000100Y43", { group: "site:a.cn" })], null],
  ];

  it.each(cases)("%s fires with a basis", (expected, claims, registry) => {
    const flags = preShortlistFlags(context(claims, registry), risk).filter((f) => f.ruleId === expected);

    expect(flags.length, `${expected} did not fire`).toBeGreaterThan(0);
    expect(flags[0]!.claimId !== null || Object.keys(flags[0]!.computed).length > 0).toBe(true);
  });

  it("needs a premium target brand for an authorization claim", () => {
    const auth = claim("authorization_claims", "雅诗兰黛官方授权一级代理", { group: "site:a.cn" });
    const withBrand = [auth, claim("brands", "estee_lauder", { group: "site:a.cn" })];

    expect(flagIds(context([auth]))).not.toContain("AUTH_CLAIM_PREMIUM");
    expect(flagIds(context(withBrand))).toContain("AUTH_CLAIM_PREMIUM");
  });

  it("raises REGISTRY_PENDING only once the shortlist is known", () => {
    const claims = [claim("legal_name", "某某贸易有限公司", { group: "site:a.cn" })];

    expect(flagIds(context(claims))).not.toContain("REGISTRY_PENDING");
    expect(postShortlistFlags(context(claims, null, true), risk).map((f) => f.ruleId)).toContain("REGISTRY_PENDING");
  });

  it("raises nothing for a clean supplier", () => {
    const claims = ["site:a.cn", "1688:s1"].flatMap((group) => [
      claim("legal_name", "广州某某贸易有限公司", { group }),
      claim("phone", "+862087654321", { group }),
      claim("address", "广州市越秀区解放南路8号", { group }),
    ]);
    claims.push(claim("uscc", VALID_USCC, { group: "site:a.cn" }));

    expect(flagIds(context(claims))).toEqual(new Set());
  });
});

describe("classify", () => {
  const cases: [string, Claim[], string, string][] = [
    [
      "1688 manufacturer",
      [claim("1688.business_model", "生产厂家", { group: "1688:s1", norm: "生产厂家" })],
      "oem",
      "rule:oem_1688_manufacturer",
    ],
    ["agent", [claim("self_described_type", "广州总代理", { group: "site:a.cn" })], "distributor", "rule:distributor_agent"],
    [
      "retail store",
      [
        claim("self_described_type", "专柜零售门店", { group: "site:a.cn" }),
        claim("brands", "lancome", { group: "site:a.cn" }),
      ],
      "retail",
      "rule:retail_store",
    ],
    ["unrelated", [claim("legal_name", "某某电子有限公司", { group: "site:a.cn" })], "unrelated", "rule:unrelated"],
  ];

  it.each(cases)("rules override the LLM: %s", (_, claims, label, source) => {
    const decision = classify(context(claims), pipelineCfg.classify, { label: "trading", reason: "x" });

    expect([decision.label, decision.source]).toEqual([label, source]);
  });

  it("falls back to the LLM, then to the default", () => {
    const ctx = context([
      claim("brands", "estee_lauder", { group: "site:a.cn" }),
      claim("wholesale_signals", "批发", { group: "site:a.cn" }),
    ]);

    expect(classify(ctx, pipelineCfg.classify, { label: "trading", reason: "Công ty thương mại" }).source).toBe("llm");
    // Without the LLM, the page's wholesale wording decides as a fallback rule…
    expect(classify(ctx, pipelineCfg.classify, null)).toMatchObject({ label: "wholesaler", source: "rule:wholesaler_signals", fallback: true });
    // …and with no signal at all, the default.
    expect(classify(context([claim("brands", "estee_lauder", { group: "site:a.cn" })]), pipelineCfg.classify, null).source).toBe("default");
  });
});
