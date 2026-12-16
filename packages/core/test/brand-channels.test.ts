import { describe, expect, it } from "vitest";

import { recompute } from "../src/snapshot.ts";
import { TODAY, claim, pipelineCfg } from "./fixtures.ts";

const targetsFor = (brandKeys: string[]) => ({ brandKeys, cityKey: "guangzhou", supplierTypes: ["wholesaler", "trading"] });

function supplierOf(names: { legal?: string; company?: string }, brandKey: string, extra: ReturnType<typeof claim>[] = []) {
  const group = "site:x.cn";
  const claims = [
    ...(names.legal ? [claim("legal_name", names.legal, { group })] : []),
    ...(names.company ? [claim("company_name", names.company, { group })] : []),
    claim("phone", "+862011112222", { group }),
    claim("wholesale_signals", "批发", { group }),
    claim("brands", brandKey, { group }),
    ...extra,
  ];
  const { suppliers } = recompute({ claims, targets: targetsFor([brandKey]), today: TODAY }, pipelineCfg);
  expect(suppliers).toHaveLength(1);
  return suppliers[0]!;
}

describe("brand owners and official channels", () => {
  it.each([
    ["欧莱雅(中国)有限公司", "lancome"],
    ["欧莱雅(中国)有限公司", "kiehls"],
    ["雅诗兰黛(上海)商贸有限公司", "mac"],
    ["资生堂(中国)投资有限公司", "nars"],
  ])("labels the owner group %s as the brand owner in a %s run", (legal, brandKey) => {
    const supplier = supplierOf({ legal }, brandKey);
    expect(supplier.decision.label).toBe("brand_owner");
    expect(supplier.shortlistRank).toBeNull();
  });

  it("keeps a reseller whose name carries the group as a supplier", () => {
    expect(supplierOf({ legal: "广州欧莱雅化妆品批发有限公司" }, "lancome").decision.label).toBe("wholesaler");
  });

  it.each(["中免日上", "兰蔻天河城专柜", "迪奥官方旗舰店"])("labels %s as retail", (company) => {
    expect(supplierOf({ company }, "dior").decision.label).toBe("retail");
  });

  it("keeps a trading company that mentions counters", () => {
    expect(supplierOf({ legal: "广州专柜美妆贸易有限公司" }, "dior").decision.label).not.toBe("retail");
  });
});

describe("grey-market and counterfeit wording", () => {
  const flags = (text: string) => supplierOf({ legal: "广州某某贸易有限公司" }, "estee_lauder", [claim("self_described_type", text, { group: "site:x.cn" })]).flags.map((f) => [f.ruleId, f.level]);

  it("warns about grey-market stock without excluding it", () => {
    expect(flags("香港带货 港货 现货")).toContainEqual(["GREY_MARKET_KW", "warning"]);
    expect(flags("工厂直供 一手货源")).toContainEqual(["FACTORY_DIRECT_BRAND", "warning"]);
    expect(flags("保税仓发货")).toContainEqual(["BONDED_STOCK", "note"]);
  });

  it("still marks counterfeit wording critical", () => {
    expect(flags("高仿 1:1 原单")).toContainEqual(["COUNTERFEIT_KW", "critical"]);
  });
});
