import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { DEFAULT_DEDUP, dedupConfigSchema } from "../src/config.ts";
import { clusterMentions, type Cluster } from "../src/dedup.ts";
import type { Claim } from "../src/models.ts";
import { claim } from "./fixtures.ts";

const CFG = DEFAULT_DEDUP;
const USCC_A = "91350100M000100Y43";
const USCC_B = "91440101MA59TNF34Q";

function keys(clusters: readonly Cluster[]): string[][] {
  return clusters.map((c) => [...new Set(c.mentionKeys)].sort()).sort((a, b) => a.join().localeCompare(b.join()));
}

describe("clusterMentions", () => {
  it("merges mentions sharing a USCC", () => {
    const claims = [
      claim("uscc", USCC_A, { group: "site:a.cn" }),
      claim("uscc", USCC_A, { group: "1688:shop1" }),
      claim("uscc", USCC_B, { group: "site:b.cn" }),
    ];

    expect(keys(clusterMentions(claims, CFG))).toEqual([["1688:shop1", "site:a.cn"], ["site:b.cn"]]);
  });

  it("merges on a shared phone unless blocklisted or too common", () => {
    const phone = "+862087654321";
    const claims = [claim("phone", phone, { group: "site:a.cn" }), claim("phone", phone, { group: "dir:1" })];
    expect(clusterMentions(claims, CFG)).toHaveLength(1);

    const blocklisted = dedupConfigSchema.parse({ shared_phone_blocklist: [phone] });
    expect(clusterMentions(claims, blocklisted)).toHaveLength(2);

    const common = [0, 1, 2, 3].map((i) => claim("phone", "+864001234567", { group: `site:s${i}.cn` }));
    expect(clusterMentions(common, CFG)).toHaveLength(4);
  });

  it("merges on an own domain but not on a platform domain", () => {
    const claims = [
      claim("website", "a.cn", { group: "site:a.cn" }),
      claim("website", "a.cn", { group: "dir:1" }),
      claim("website", "1688.com", { group: "dir:2" }),
      claim("website", "1688.com", { group: "dir:3" }),
    ];

    expect(keys(clusterMentions(claims, CFG))).toEqual([["dir:1", "site:a.cn"], ["dir:2"], ["dir:3"]]);
  });

  it("needs a similar name and the same district for a weak edge", () => {
    const company = (group: string, name: string, address: string): Claim[] => [
      claim("legal_name", name, { group }),
      claim("address", address, { group }),
    ];
    // Shop-style names (no legal form) only merge through the weak name + place edge.
    const claims = [
      ...company("site:a.cn", "广州市某某贸易商行", "广州市越秀区解放南路8号"),
      ...company("dir:1", "某某贸易商行", "广州市越秀区解放南路8号A栋"),
      ...company("dir:2", "某某贸易商行", "广州市白云区石井街道"),
    ];

    expect(keys(clusterMentions(claims, CFG))).toEqual([["dir:1", "site:a.cn"], ["dir:2"]]);
  });

  it("merges the same full legal name across sites, unless the addresses are in different cities", () => {
    const claims = [
      claim("legal_name", "卓伊斯(广州)国际贸易有限公司", { group: "site:a.cn" }),
      claim("company_name", "卓伊斯（广州）国际贸易有限公司", { group: "site:b.cn" }),
      claim("address", "北京市朝阳区太阳宫中路16号", { group: "site:b.cn" }),
      claim("legal_name", "合肥御茵贸易有限公司", { group: "site:c.cn" }),
      claim("address", "合肥市蜀山区长江西路1号", { group: "site:c.cn" }),
      claim("legal_name", "合肥御茵贸易有限公司", { group: "site:d.cn" }),
      claim("legal_name", "某某贸易有限公司", { group: "site:e.cn" }),
      claim("address", "广州市天河区天河路1号", { group: "site:e.cn" }),
      claim("legal_name", "某某贸易有限公司", { group: "site:f.cn" }),
      claim("address", "成都市武侯区人民南路1号", { group: "site:f.cn" }),
    ];

    expect(keys(clusterMentions(claims, CFG))).toEqual([["site:a.cn", "site:b.cn"], ["site:c.cn", "site:d.cn"], ["site:e.cn"], ["site:f.cn"]]);
  });

  it("allows a weak edge in the same city when the district is unknown on both sides", () => {
    const claims = ["site:a.cn", "dir:1"].flatMap((group) => [
      claim("legal_name", "某某贸易有限公司", { group }),
      claim("address", "义乌市福田街道宾王路18号", { group }),
    ]);

    expect(clusterMentions(claims, CFG)).toHaveLength(1);
  });

  it("refuses a merge that would join two valid USCCs", () => {
    const phone = "+862087654321";
    const claims = [
      claim("uscc", USCC_A, { group: "site:a.cn" }),
      claim("phone", phone, { group: "site:a.cn" }),
      claim("uscc", USCC_B, { group: "site:b.cn" }),
      claim("phone", phone, { group: "site:b.cn" }),
    ];

    const clusters = clusterMentions(claims, CFG);

    expect(clusters).toHaveLength(2);
    expect(clusters.every((c) => c.dedupConflict)).toBe(true);
  });

  it("creates no edge from an invalid USCC", () => {
    const claims = [
      claim("uscc", "91350100M000100Y44", { group: "site:a.cn" }),
      claim("uscc", "91350100M000100Y44", { group: "site:b.cn" }),
    ];

    expect(clusterMentions(claims, CFG)).toHaveLength(2);
  });

  it("does not depend on input order", () => {
    const groups = [...[0, 1, 2, 3, 4, 5].map((i) => `site:s${i}.cn`), ...[0, 1, 2].map((i) => `1688:shop${i}`)];
    const row = fc.tuple(
      fc.constantFrom(...groups),
      fc.constantFrom("+862087654321", "+8613800138000", "+862088888888"),
      fc.constantFrom(USCC_A, USCC_B, ""),
    );
    fc.assert(
      fc.property(fc.array(row, { minLength: 1, maxLength: 12 }), (rows) => {
        const claims = [
          ...rows.map(([group, phone]) => claim("phone", phone, { group })),
          ...rows.filter(([, , uscc]) => uscc).map(([group, , uscc]) => claim("uscc", uscc, { group })),
        ];
        expect(keys(clusterMentions(claims, CFG))).toEqual(keys(clusterMentions([...claims].reverse(), CFG)));
      }),
      { numRuns: 150 },
    );
  });
});
