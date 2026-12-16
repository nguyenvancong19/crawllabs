import { describe, expect, it } from "vitest";

import { DEFAULT_DEDUP } from "../src/config.ts";
import { verifyField, verifySupplier } from "../src/crosscheck.ts";
import { clusterMentions } from "../src/dedup.ts";
import type { Claim } from "../src/models.ts";
import { candidateKeys, canonicalRecord, canonicalValues, matchReference, supplierKey } from "../src/supplier.ts";
import { claim } from "./fixtures.ts";

const USCC = "91350100M000100Y43";
const CFG = DEFAULT_DEDUP;

function keyOf(claims: Claim[]): string {
  const cluster = clusterMentions(claims, CFG)[0]!;
  return supplierKey(candidateKeys(cluster, canonicalRecord(cluster.claims)));
}

describe("supplier view", () => {
  it("prefers values seen in more groups, then group priority", () => {
    const claims = [
      claim("phone", "+862011111111", { group: "dir:1" }),
      claim("phone", "+862022222222", { group: "site:a.cn" }),
      claim("phone", "+862011111111", { group: "1688:s1" }),
    ];

    const values = canonicalValues(claims, "phone");

    expect(values.map((v) => v.value)).toEqual(["+862011111111", "+862022222222"]);
    expect(values[0]!.groups).toEqual(["1688:s1", "dir:1"]);
  });

  it("nests 1688 fields and lists multi-value fields", () => {
    const record = canonicalRecord([
      claim("legal_name", "广州某某贸易有限公司", { group: "site:a.cn" }),
      claim("phone", "+862011111111", { group: "site:a.cn" }),
      claim("phone", "+8613800138000", { group: "site:a.cn" }),
      claim("1688.chengxintong_years", "8", { group: "1688:s1" }),
    ]);

    expect(record.legal_name).toBe("广州某某贸易有限公司");
    expect(record.name).toBe("广州某某贸易有限公司");
    expect([...(record.phone as string[])].sort()).toEqual(["+8613800138000", "+862011111111"]);
    expect(record["1688"]).toEqual({ chengxintong_years: "8" });
  });

  it("keys a supplier by USCC, then phone, then name+address", () => {
    expect(
      keyOf([claim("uscc", USCC, { group: "site:a.cn" }), claim("phone", "+862011111111", { group: "site:a.cn" })]),
    ).toBe(`uscc:${USCC}`);
    expect(keyOf([claim("phone", "+862011111111", { group: "dir:9" })])).toBe("phone:+862011111111");
    expect(keyOf([claim("legal_name", "某某贸易有限公司", { group: "dir:8" })])).toMatch(/^nameaddr:[0-9a-f]{16}$/);
  });

  it("matches the reference list by phone, domain and fuzzy name", () => {
    const record = canonicalRecord([
      claim("legal_name", "广州市某某贸易有限公司", { group: "site:a.cn" }),
      claim("phone", "+862011111111", { group: "site:a.cn" }),
      claim("website", "https://www.a.cn/", { group: "site:a.cn" }),
    ]);

    expect(matchReference(record, [{ kind: "phone", normValue: "+862011111111" }], CFG)).not.toBeNull();
    expect(matchReference(record, [{ kind: "domain", normValue: "a.cn" }], CFG)).not.toBeNull();
    expect(matchReference(record, [{ kind: "name", normValue: "某某贸易有限公司" }], CFG)).not.toBeNull();
    expect(
      matchReference(
        record,
        [
          { kind: "name", normValue: "另一家公司" },
          { kind: "phone", normValue: "+869999" },
        ],
        CFG,
      ),
    ).toBeNull();
  });
});

describe("cross-check", () => {
  it("is verified when the registry matches", () => {
    const registry = { found: true, uscc: USCC, legalName: "X", foundedDate: "2015-01-01" };

    expect(verifyField("uscc", [claim("uscc", USCC, { group: "site:a.cn" })], registry)?.status).toBe("verified");
  });

  it("needs two independent groups to be cross-checked", () => {
    const one = [claim("address", "广州市越秀区解放南路8号", { group: "site:a.cn" })];
    const two = [...one, claim("address", "广州市越秀区解放南路8号", { group: "1688:s1" })];

    expect(verifySupplier(one, null).address?.status).toBe("unverified");
    expect(verifySupplier(two, null).address?.status).toBe("cross_checked");
  });

  it("flags different single values and disjoint phones as conflicts", () => {
    const names = [
      claim("legal_name", "甲贸易有限公司", { group: "site:a.cn" }),
      claim("legal_name", "乙贸易有限公司", { group: "dir:1" }),
    ];
    const phones = [
      claim("phone", "+862011111111", { group: "site:a.cn" }),
      claim("phone", "+862022222222", { group: "dir:1" }),
    ];
    const shared = [...phones, claim("phone", "+862011111111", { group: "1688:s1" })];

    expect(verifySupplier(names, null).legal_name?.status).toBe("conflict");
    expect(verifySupplier(phones, null).phone?.status).toBe("conflict");
    expect(verifySupplier(shared, null).phone?.status).toBe("cross_checked");
  });

  it("does not treat contradictions within one source as a conflict", () => {
    const claims = [
      claim("uscc", "91350100M000100Y43", { group: "site:a.cn" }),
      claim("uscc", "91440101MA59TNF34Q", { group: "site:a.cn" }),
    ];

    expect(verifySupplier(claims, null).uscc?.status).toBe("unverified");
  });

  it("does not treat near-identical addresses as a conflict", () => {
    const claims = [
      claim("address", "广州市越秀区解放南路8号", { group: "site:a.cn" }),
      claim("address", "广州市越秀区解放南路8号A栋", { group: "dir:1" }),
    ];

    expect(verifySupplier(claims, null).address?.status).not.toBe("conflict");
  });
});
