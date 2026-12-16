import { describe, expect, it } from "vitest";

import { DEFAULT_DEDUP, leadScoringConfigSchema, scoringConfigSchema } from "../src/config.ts";
import type { Claim } from "../src/models.ts";
import { recompute, type SnapshotInputs, type SupplierResult } from "../src/snapshot.ts";
import { TODAY, claim, leadPipelineCfg, pipelineCfg, targets } from "./fixtures.ts";

const site = { group: "site:a.cn" };
const shop = { group: "1688:s1" };

/** A multi-brand wholesaler with B2B channels and stock: high potential, nothing about how to reach it yet. */
function wholesaler(name = "广州美源贸易有限公司", options = site): Claim[] {
  return [
    claim("legal_name", name, options),
    claim("brands", "estee_lauder", options),
    claim("brands", "lancome", options),
    claim("brands", "dior", options),
    claim("wholesale_signals", "专业批发进口化妆品", options),
    claim("scale_signals", "2000平米仓库", options),
    claim("self_described_type", "招商代理, 批发零售", options),
  ];
}

const claimBrand = (c: Claim) => c.normValue ?? c.rawValue;
const phone = (value: string, options: { group: string; quote?: string }) =>
  claim("phone", value, { ...options, norm: value, quote: options.quote ?? `电话: ${value}` });

function lead(claims: Claim[], extra: Partial<SnapshotInputs> = {}): SupplierResult {
  const { suppliers } = recompute({ claims, targets, today: TODAY, ...extra }, leadPipelineCfg);
  expect(suppliers).toHaveLength(1);
  return suppliers[0]!;
}

describe("lead scoring config", () => {
  it("parses the shipped defaults as lead scoring and the old versions as legacy", () => {
    expect(leadPipelineCfg.scoring.schema_ver).toBe("2");
    expect(scoringConfigSchema.parse(pipelineCfg.scoring)).not.toHaveProperty("potential");
  });

  it("rejects potential weights that do not sum to 100", () => {
    const body = { ...leadPipelineCfg.scoring, potential: { only: { weight: 50, signals: [{ when: { has_claim: "x" }, s: 1, reason: "r" }] } } };

    expect(() => leadScoringConfigSchema.parse(body)).toThrow(/sum to 100/);
  });
});

describe("lead scoring", () => {
  it("keeps a high-potential wholesaler without contacts as group B to find contacts for", () => {
    const s = lead(wholesaler());

    expect(s.score.total).toBeGreaterThanOrEqual(50);
    expect(s.priorityGroup).toBe("B");
    expect(s.followUp).toBe("need_contact");
    expect(s.shortlistRank).toBe(1);
    expect(s.businessTags).toEqual(expect.arrayContaining(["wholesale", "multi_brand", "import_trading", "retail"]));
  });

  it("puts it in group A once its own phone is known", () => {
    const s = lead([...wholesaler(), phone("+862087654321", site)]);

    expect(s.priorityGroup).toBe("A");
    expect(s.followUp).toBe("ready");
    expect(s.contacts).toContainEqual(expect.objectContaining({ kind: "phone", owner: "company", provenance: "self_declared", confidence: "medium" }));
    expect(s.score.contact?.breakdown.own_phone?.points).toBe(30);
  });

  it("does not count an exhibition organiser's phone as a way to reach the company", () => {
    const expo = { group: "dir:expo.example.com", quote: "组委会电话: +862011112222" };
    const s = lead([...wholesaler(), claim("legal_name", "广州美源贸易有限公司", expo), phone("+862011112222", expo)]);

    expect(s.contacts).toContainEqual(expect.objectContaining({ kind: "phone", owner: "organizer", confidence: "low" }));
    expect(s.priorityGroup).toBe("B");
  });

  it("marks a phone two unrelated leads carry as shared", () => {
    const other = { group: "site:b.cn" };
    const { suppliers } = recompute({
      claims: [...wholesaler("广州美源贸易有限公司", { group: "dir:x.com" }), phone("+8613800138000", { group: "dir:x.com" }),
        claim("legal_name", "深圳另一家贸易有限公司", other), claim("brands", "estee_lauder", other), phone("+8613800138000", other)],
      targets, today: TODAY,
    }, { ...leadPipelineCfg, dedup: { ...DEFAULT_DEDUP, max_entities_per_phone: 1 } });
    const owners = suppliers.flatMap((s) => (s.contacts ?? []).filter((c) => c.kind === "phone").map((c) => c.owner));

    expect(suppliers).toHaveLength(2);
    expect(owners).toContain("shared");
  });

  it("puts a pure manufacturer in group D and leaves it off the shortlist", () => {
    const factory = [claim("legal_name", "广州美源生物科技有限公司", site), claim("brands", "estee_lauder", site),
      claim("self_described_type", "源头工厂 OEM代工 贴牌", site), phone("+862087654321", site)];
    const s = lead(factory);

    expect(s.businessTags).toEqual(["oem_odm"]);
    expect(s.priorityGroup).toBe("D");
    expect(s.shortlistRank).toBeNull();
  });

  it("keeps a manufacturer that also wholesales and distributes", () => {
    const s = lead([...wholesaler(), claim("self_described_type", "源头工厂 OEM代工", site), phone("+862087654321", site)]);

    expect(s.businessTags).toEqual(expect.arrayContaining(["oem_odm", "wholesale"]));
    expect(s.priorityGroup).toBe("A");
  });

  it("lowers, without excluding, a lead in another segment (domestic mass-market)", () => {
    const single = wholesaler().filter((c) => c.field !== "brands" || claimBrand(c) === "estee_lauder");
    const s = lead([...single, claim("wholesale_signals", "国货平价化妆品批发", site), phone("+862087654321", site)]);

    expect(s.flags).toContainEqual(expect.objectContaining({ ruleId: "DOMESTIC_MASS", level: "warning" }));
    expect(s.score.penalty.points).toBe(10);
    expect(s.priorityGroup).not.toBe("D");
  });

  it("gives a reachable lead with thin potential group C, to be checked", () => {
    const thin = [claim("legal_name", "广州小店商贸有限公司", site), claim("brands", "estee_lauder", site), phone("+862087650000", site)];
    const s = lead(thin);

    expect(s.score.total).toBeLessThan(50);
    expect(s.priorityGroup).toBe("C");
    expect(s.followUp).toBe("need_check");
  });

  it("never holds missing registry data against a lead", () => {
    const s = lead([...wholesaler(), phone("+862087654321", site)], {
      registryByKey: new Map([["phone:+862087654321", { found: false }]]),
    });

    expect(s.flags).toContainEqual(expect.objectContaining({ ruleId: "NO_LEGAL_ENTITY", level: "note" }));
    expect(s.priorityGroup).toBe("A");
  });

  it("asks to check a lead whose sources disagree, without deducting points", () => {
    const s = lead([...wholesaler(), phone("+862087654321", site), ...wholesaler("广州美源贸易有限公司", shop), phone("+862099998888", shop)]);

    expect(s.flags).toContainEqual(expect.objectContaining({ ruleId: "PHONE_CONFLICT", level: "check" }));
    expect(s.score.penalty.points).toBe(0);
    expect(s.followUp).toBe("need_check");
  });

  it("does not take a store list's numbers for the company's own", () => {
    const numbers = Array.from({ length: 8 }, (_, i) => phone(`+86208765432${i}`, site));
    const s = lead([...wholesaler(), ...numbers]);

    expect(s.contacts?.filter((c) => c.kind === "phone").every((c) => c.owner === "listing")).toBe(true);
    expect(s.priorityGroup).toBe("B");
  });

  it("drops filler numbers and gives a marketplace's 400 line to the marketplace", () => {
    const market = { group: "site:jianke.com" };
    const s = lead([...wholesaler(), phone("+8613000000000", site), claim("legal_name", "广州美源贸易有限公司", market), phone("+864000037368", market)]);

    expect(s.contacts?.map((c) => c.value)).not.toContain("+8613000000000");
    expect(s.contacts).toContainEqual(expect.objectContaining({ value: "+864000037368", owner: "platform" }));
  });

  it("leaves a brand counter with a phone out of group C", () => {
    const counter = [claim("company_name", "雅诗兰黛(广州正佳)专柜", site), claim("brands", "estee_lauder", site), phone("+862038330213", site)];
    const s = lead(counter);

    expect(s.score.total).toBeLessThan(20);
    expect(s.priorityGroup).toBeNull();
  });

  it("puts a page named only after a brand in group D", () => {
    const s = lead([claim("company_name", "优色林", site), ...wholesaler("优色林").slice(1)]);

    expect(s.decision.label).toBe("brand_owner");
    expect(s.priorityGroup).toBe("D");
  });

  it("is deterministic whatever the claim order", () => {
    const claims = [...wholesaler(), phone("+862087654321", site)];
    const first = recompute({ claims, targets, today: TODAY }, leadPipelineCfg);
    const second = recompute({ claims: [...claims].reverse(), targets, today: TODAY }, leadPipelineCfg);

    expect(second.resultSha256).toBe(first.resultSha256);
  });

  it("adds nothing to snapshots of runs pinned to the legacy scoring", () => {
    const { suppliers } = recompute({ claims: wholesaler(), targets, today: TODAY }, pipelineCfg);

    expect(Object.keys(suppliers[0]!)).not.toContain("priorityGroup");
    expect(Object.keys(suppliers[0]!)).not.toContain("contacts");
  });
});
