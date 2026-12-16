import { describe, expect, it } from "vitest";

import type { Claim } from "../src/models.ts";
import { recompute, type SnapshotInputs } from "../src/snapshot.ts";
import { TODAY, claim, pipelineCfg, targets } from "./fixtures.ts";

const USCC = "91440101MA59TNF34Q";

function goodSupplier(): Claim[] {
  const a = { group: "site:a.cn" };
  const b = { group: "1688:s1" };
  return [
    claim("legal_name", "广州某某贸易有限公司", a),
    claim("legal_name", "广州某某贸易有限公司", b),
    claim("phone", "+862087654321", a),
    claim("address", "广州市越秀区解放南路8号", a),
    claim("address", "广州市越秀区解放南路8号", b),
    claim("uscc", USCC, a),
    claim("brands", "estee_lauder", a),
    claim("brands", "lancome", b),
    claim("founded", "成立于2018年", a),
  ];
}

/** The page names a target brand: what makes a cluster a lead at all. */
const brand = (group: string) => claim("brands", "estee_lauder", { group });

function only(inputs: SnapshotInputs) {
  const { suppliers } = recompute(inputs, pipelineCfg);
  expect(suppliers).toHaveLength(1);
  return suppliers[0]!;
}

/** Deterministic Fisher–Yates with a tiny LCG so the shuffle is reproducible. */
function shuffle<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed;
  for (let i = out.length - 1; i > 0; i--) {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

describe("scoring and snapshot", () => {
  it("follows the PL01 formulas", () => {
    const supplier = only({
      claims: goodSupplier(),
      targets,
      today: TODAY,
      llmTypes: new Map([[`uscc:${USCC}`, { label: "trading", reason: "TM" }]]),
    });
    const points = Object.fromEntries(Object.entries(supplier.score.breakdown).map(([name, c]) => [name, c.points]));

    expect(points).toEqual({
      type_match: 25, // đúng loại đã chọn
      legal_verified: 10, // USCC hợp lệ, chưa tra cứu → 0.5 × 20
      brand_mention: 15, // 2 nguồn độc lập
      crosscheck_level: 10, // tên + địa chỉ đối chiếu, SĐT 1 nguồn → 2/3 × 15
      years_active: 15, // 2018 → 8 năm ≥ 5
      city_match: 10,
    });
    expect(supplier.score.total).toBe(85);
    expect(supplier.shortlistRank).toBe(1);
    expect(new Set(supplier.flags.map((f) => f.ruleId))).toEqual(new Set(["REGISTRY_PENDING"]));
  });

  it("raises the legal score and clears REGISTRY_PENDING after registry verification", () => {
    const registry = { found: true, uscc: USCC, legalName: "广州某某贸易有限公司", businessScope: "化妆品批发" };
    const supplier = only({
      claims: goodSupplier(),
      targets,
      today: TODAY,
      registryByKey: new Map([[`uscc:${USCC}`, registry]]),
    });

    expect(supplier.score.breakdown.legal_verified?.points).toBe(20);
    expect(supplier.flags.map((f) => f.ruleId)).not.toContain("REGISTRY_PENDING");
  });

  it("excludes a supplier with a critical flag from the shortlist", () => {
    const counterfeit = [...goodSupplier(), claim("wholesale_signals", "高仿 1:1 批发", { group: "site:a.cn" })];

    const supplier = only({ claims: counterfeit, targets, today: TODAY });

    expect(supplier.flags.some((f) => f.level === "critical")).toBe(true);
    expect(supplier.shortlistRank).toBeNull();
  });

  it("marks a supplier on the reference list as not new", () => {
    const reference = { kind: "phone", normValue: "+862087654321" } as const;

    const supplier = only({ claims: goodSupplier(), targets, today: TODAY, referenceItems: [reference] });

    expect(supplier.isNew).toBe(false);
    expect(supplier.newMatch).toEqual(reference);
  });

  it("is deterministic and independent of claim order", () => {
    const other = [
      claim("legal_name", "深圳某某美妆商行", { group: "site:b.cn" }),
      claim("phone", "+8675526543210", { group: "site:b.cn" }),
      claim("address", "深圳市宝安区西乡街道1号", { group: "site:b.cn" }),
      brand("site:b.cn"),
    ];
    const claims = [...goodSupplier(), ...other];

    const first = recompute({ claims, targets, today: TODAY }, pipelineCfg);
    const second = recompute({ claims: shuffle(claims, 7), targets, today: TODAY }, pipelineCfg);

    expect(first.suppliers).toHaveLength(2);
    expect(second.resultSha256).toBe(first.resultSha256);
    const keys = first.suppliers.map((s) => s.supplierKey);
    expect(keys).toEqual([...keys].sort());
  });

  it("ignores every fact of a page set aside as news, a job ad or a brand site", () => {
    const evidence = (c: Claim): Claim => ({ ...c, evidenceId: 9_001 });
    const news = [claim("page_kind", "editorial", { group: "site:news.cn" }), claim("phone", "+862011112222", { group: "site:news.cn" }), claim("company_name", "某某贸易有限公司", { group: "site:news.cn" })].map(evidence);

    const { suppliers } = recompute({ claims: [...goodSupplier(), ...news], targets, today: TODAY }, pipelineCfg);

    expect(suppliers.map((s) => s.supplierKey)).toEqual([`uscc:${USCC}`]);
  });

  it("keeps a supplier proven to be elsewhere off the shortlist", () => {
    // Same facts apart from the address; USCC and phone (both Guangzhou) removed.
    const at = (address: string) =>
      goodSupplier()
        .filter((c) => c.field !== "uscc" && c.field !== "phone")
        .map((c) => (c.field === "address" ? { ...c, rawValue: address, normValue: address } : c));

    const elsewhere = only({ claims: at("深圳市南山区科技园1号"), targets, today: TODAY });
    const inside = only({ claims: at("广州市越秀区解放南路8号"), targets, today: TODAY });

    expect(elsewhere.regionStatus).toBe("outside");
    expect(elsewhere.flags.some((f) => f.level === "critical")).toBe(false);
    expect(elsewhere.shortlistRank).toBeNull();
    expect(inside.regionStatus).toBe("match");
    expect(inside.shortlistRank).toBe(1);
  });

  it("shows addresses and company names as found, not their comparison form", () => {
    const supplier = only({ claims: goodSupplier(), targets, today: TODAY });

    expect(supplier.record.address).toBe("广州市越秀区解放南路8号");
    expect(supplier.record.legal_name).toBe("广州某某贸易有限公司");
    expect(supplier.verification.address?.value).toBe("广州市越秀区解放南路8号");
  });

  it("ignores stored addresses that are sentences, not addresses", () => {
    const junk = claim("address", "在哪里?怎么联系?-爱厂家", { group: "site:a.cn" });
    const supplier = only({ claims: [...goodSupplier(), junk], targets, today: TODAY });

    expect(supplier.claimIds).not.toContain(junk.id);
  });

  it("marks suppliers new only against a loaded reference list", () => {
    expect(only({ claims: goodSupplier(), targets, today: TODAY }).isNew).toBe(false);
    expect(only({ claims: goodSupplier(), targets, today: TODAY, referenceItems: [{ kind: "phone", normValue: "+8610000000" }] }).isNew).toBe(true);
  });

  it.each([
    ["雅诗兰黛(上海)商贸有限公司", "site:elsh.cn", "brand_owner"],
    ["广州兰蔻化妆品有限公司", "site:lcgz.cn", "brand_owner"],
    ["广州雅诗兰黛化妆品批发有限公司", "site:pifa.cn", "wholesaler"],
  ])("labels %s as %s from its name", (name, group, label) => {
    const claims = [claim("legal_name", name, { group }), claim("phone", "+862011112222", { group }), claim("wholesale_signals", "批发", { group }), brand(group)];
    const supplier = only({ claims, targets, today: TODAY });

    expect(supplier.decision.label).toBe(label);
    if (label === "brand_owner") expect(supplier.shortlistRank).toBeNull();
  });

  it("labels facts from the brand's official website as the brand owner", () => {
    const group = "site:esteelauder.com.cn";
    const supplier = only({ claims: [claim("company_name", "雅诗兰黛官方商城", { group }), claim("phone", "+864008200015", { group }), brand(group)], targets, today: TODAY });

    expect(supplier.decision).toMatchObject({ label: "brand_owner", source: "rule:brand_owner_site" });
  });

  it("leaves out phones that did not normalise", () => {
    const claims = [...goodSupplier(), { ...claim("phone", "-", { group: "site:a.cn" }), normValue: null }, { ...claim("phone", "1341463**", { group: "site:a.cn" }), normValue: null }];
    expect(only({ claims, targets, today: TODAY }).record.phone).toEqual(["+862087654321"]);
  });

  it("judges stored counterfeit keywords again: a time or an article about fakes is not an offer", () => {
    const group = { group: "site:a.cn" };
    const flagsOf = (raw: string, quote: string) =>
      only({ claims: [...goodSupplier(), { ...claim("risk_keyword", raw, group), quote }], targets, today: TODAY }).flags.map((f) => f.ruleId);
    expect(flagsOf("1:1", "更新时间：2025-09-24 11:16")).not.toContain("COUNTERFEIT_KW");
    expect(flagsOf("高仿", "高仿与精仿化妆品 1:1复制的“合格”背后隐藏了什么？")).not.toContain("COUNTERFEIT_KW");
    expect(flagsOf("高仿", "高仿GuCci女装批发一手货源")).toContain("COUNTERFEIT_KW");
  });

  it("drops clusters that only carry page signals", () => {
    const news = [claim("brands", "estee_lauder", { group: "site:news.cn" }), claim("wholesale_signals", "批发", { group: "site:blog.cn" })];

    const { suppliers } = recompute({ claims: [...goodSupplier(), ...news], targets, today: TODAY }, pipelineCfg);

    expect(suppliers.map((s) => s.supplierKey)).toEqual([`uscc:${USCC}`]);
  });

  it("gives clusters with the same name and no address distinct keys", () => {
    const claims = ["site:x.cn", "site:y.cn"].flatMap((group) => [claim("company_name", "某某美妆", { group }), brand(group)]);

    const keys = recompute({ claims, targets, today: TODAY }, pipelineCfg).suppliers.map((s) => s.supplierKey);

    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
    expect(keys.every((k) => /^nameaddr:[0-9a-f]{16}@[0-9a-f]{12}$/.test(k))).toBe(true);
  });

  it("keys suppliers sharing a phone by their next own candidate", () => {
    const shared = "+862000000000";
    const claims = ["甲", "乙", "丙", "丁"].flatMap((n, i) => [
      claim("company_name", `广州${n}贸易有限公司`, { group: `site:s${i}.cn` }),
      claim("phone", shared, { group: `site:s${i}.cn` }),
      brand(`site:s${i}.cn`),
    ]);

    const keys = recompute({ claims, targets, today: TODAY }, pipelineCfg).suppliers.map((s) => s.supplierKey);

    expect(keys).toHaveLength(4);
    expect(new Set(keys).size).toBe(4);
    expect(keys.every((k) => k.startsWith("nameaddr:") && !k.includes("@"))).toBe(true);
  });
});

describe("broad longlist rollback", () => {
  it("does not gate existing company facts behind a previous pending supplier review", () => {
    const group = "site:pending.cn";
    const result = only({ claims: [claim("supplier_review", "pending", { group }), claim("legal_name", "广州某某贸易有限公司", { group }), brand(group)], targets, today: TODAY });
    expect(result.record.name).toBeTruthy();
  });
  it("drops a site that only has a domain: no name, phone or address to contact (news, platforms)", () => {
    const site = (host: string) => [claim("website", `https://${host}`, { group: `site:${host}` }), brand(`site:${host}`), claim("wholesale_signals", "批发", { group: `site:${host}` })];
    expect(recompute({ claims: [...site("gmw.cn"), ...site("accio.com")], targets, today: TODAY }, pipelineCfg).suppliers).toEqual([]);
    const named = only({ claims: [...site("candidate.cn"), claim("company_name", "广州候选美妆", { group: "site:candidate.cn" })], targets, today: TODAY });
    expect(named.record.website).toEqual(["candidate.cn"]);
  });

  it("drops contact-bearing clusters that never mention a target brand (OpenAI, other brands)", () => {
    const junk = [claim("company_name", "OpenAI", { group: "site:openai.com" }), claim("phone", "+14155550100", { group: "site:openai.com" })];
    const other = [claim("company_name", "某某贸易有限公司", { group: "site:o.cn" }), claim("brands", "shiseido", { group: "site:o.cn" })];

    const snapshot = recompute({ claims: [...goodSupplier(), ...junk, ...other], targets, today: TODAY }, pipelineCfg);

    expect(snapshot.suppliers.map((s) => s.supplierKey)).toEqual([`uscc:${USCC}`]);
    expect(snapshot.excludedNoBrand).toBe(2);
  });
});

it("keeps 1688 product candidates in longlist while requiring actual brand, area and any selected supplier type for shortlist", () => {
  const group = { group: "1688:candidate.1688.com" };
  const facts = goodSupplier().filter(c => c.field !== "brands").map(c => ({ ...c, sourceGroup: group.group, mentionKey: group.group }));
  const marker = claim("1688.product_match", "口红 批发", group);
  const shop = claim("1688.shop_url", "https://candidate.1688.com/", group);
  const cfg = { ...pipelineCfg, scoring: { ...pipelineCfg.scoring, shortlist: { ...pipelineCfg.scoring.shortlist, min_score: 0, exclude_types: [], exclude_levels: [] } } };
  const run = { ...targets, brandKeys: ["lancome"], supplierTypes: ["wholesaler", "distributor", "trading", "supply_chain"] };
  const compute = (claims: Claim[]) => recompute({ claims, targets: run, today: TODAY, llmTypes: new Map([[`uscc:${USCC}`, { label: "trading", reason: "test" }]]) }, cfg).suppliers[0]!;
  const pending = compute([...facts, marker, shop]);
  expect(pending).toBeTruthy();
  expect(pending.shortlistRank).toBeNull();
  expect(pending.record["1688"]).toMatchObject({ brand_status: "unverified" });
  const confirmed = compute([...facts, marker, shop, claim("brands", "lancome", group)]);
  expect(confirmed.shortlistRank).toBe(1);
  expect(confirmed.record["1688"]).toMatchObject({ brand_status: "confirmed" });
  const unknownArea = compute([marker, shop, claim("brands", "lancome", group)]);
  expect(unknownArea.regionStatus).toBe("unknown"); expect(unknownArea.shortlistRank).toBeNull();
  const outside = compute([marker, shop, claim("brands", "lancome", group), claim("address", "北京市朝阳区建国路88号", group)]);
  expect(outside.regionStatus).toBe("outside"); expect(outside.shortlistRank).toBeNull();
});
