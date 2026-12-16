import { describe, expect, it } from "vitest";

import { keywordsConfigSchema } from "../src/config.ts";
import { isPlausibleAddress } from "../src/normalize/address-check.ts";
import { checkRegion, checkRegionCode, getRegion, namedRegionLevels, regionChildren, regionPath, resolveRegions } from "../src/normalize/regions.ts";
import { targetCity, targetLabel } from "../src/target-city.ts";

describe("region catalog", () => {
  it("has the 31 mainland provinces and skips placeholder rows", () => {
    const provinces = regionChildren(null);
    expect(provinces).toHaveLength(31);
    expect(regionChildren("11").map((r) => r.name)).toContain("朝阳区");
    expect(regionChildren("11").some((r) => r.placeholder)).toBe(false);
  });

  it("builds readable paths", () => {
    expect(regionPath("440106")).toEqual(["广东省", "广州市", "天河区"]);
    expect(regionPath("110105")).toEqual(["北京市", "朝阳区"]);
    expect(getRegion("4401")).toMatchObject({ name: "广州市", level: 2, parent: "44" });
  });
});

describe("resolveRegions", () => {
  it("returns the most specific region", () => {
    expect(resolveRegions("广东省广州市天河区天河路12号")).toEqual(["440106"]);
    expect(resolveRegions("广州 白云区 石井街道")).toEqual(["440111"]);
  });

  it("does not read a street named after a city as that city", () => {
    expect(resolveRegions("中山路88号")).toEqual([]);
    expect(resolveRegions("广州市越秀区中山五路1号")).toEqual(["440104"]);
    expect(resolveRegions("广州大道中100号")).toEqual([]);
    expect(resolveRegions("深圳市福田区北京南路2号")).toEqual(["440304"]);
  });

  it("disambiguates repeated district names by the city next to them", () => {
    expect(resolveRegions("朝阳区建国路")).toHaveLength(2);
    expect(resolveRegions("北京市朝阳区建国路")).toEqual(["110105"]);
  });

  it("handles traditional characters and county-level cities without suffix", () => {
    expect(resolveRegions("廣州市天河區")).toEqual(["440106"]);
    expect(resolveRegions("浙江义乌国际商贸城")).toEqual(["330782"]);
  });
});

describe("checkRegion", () => {
  it("matches addresses inside the target", () => {
    expect(checkRegion("广州市番禺区市桥街道", "4401")).toBe("match");
    expect(checkRegion("广东省广州市天河区中山路88号", "44")).toBe("match");
    expect(checkRegion("东莞市长安镇", "4419")).toBe("match");
  });

  it("marks addresses elsewhere as outside", () => {
    expect(checkRegion("深圳市南山区科技园", "4401")).toBe("outside");
    expect(checkRegion("上海市浦东新区张江路88号", "44")).toBe("outside");
  });

  it("stays unknown when the address is unclear or less precise than the target", () => {
    expect(checkRegion("中山路8号", "4401")).toBe("unknown");
    expect(checkRegion("广东省", "4401")).toBe("unknown");
    expect(checkRegion("朝阳区建国路", "4401")).toBe("outside");
    expect(checkRegion("广州市天河区 / 上海市徐汇区", "4401")).toBe("unknown");
  });

  it("checks administrative codes such as a USCC region", () => {
    expect(checkRegionCode("440106", "4401")).toBe("match");
    expect(checkRegionCode("440300", "4401")).toBe("outside");
    expect(checkRegionCode("440000", "4401")).toBe("unknown");
    expect(checkRegionCode("999999", "4401")).toBe("unknown");
  });
});

describe("targetCity", () => {
  const cfg = keywordsConfigSchema.parse({
    brands: {},
    cities: { guangzhou: { name_cn: "广州", aliases: ["广州市"], admin_prefix: "4401", area_codes: ["020"] } },
  });

  it("keeps configured cities and derives their region from the admin prefix", () => {
    expect(targetCity(cfg, "guangzhou")).toMatchObject({ name_cn: "广州", region_code: "4401", area_codes: ["020"] });
  });

  it("builds a target from any administrative code", () => {
    expect(targetCity(cfg, "44")).toMatchObject({ name_cn: "广东", aliases: ["广东省"], region_code: "44", province: "广东省" });
    expect(targetCity(cfg, "440106")).toMatchObject({ name_cn: "广州天河区", aliases: ["天河区"], region_code: "440106" });
    expect(targetCity(cfg, "1101")).toBeNull();
    expect(targetCity(cfg, "atlantis")).toBeNull();
    expect(targetLabel(cfg, "440106")).toBe("广东省 广州市 天河区");
    expect(targetLabel(cfg, "guangzhou")).toBe("广州");
  });
});

describe("cities without districts", () => {
  it("treats Dongguan's repeated name as the city itself", () => {
    expect(regionChildren("4419")).toEqual([]);
    expect(resolveRegions("东莞市长安镇")).toEqual(["4419"]);
    expect(checkRegionCode("441900", "4419")).toBe("match");
  });
});

describe("plausible addresses", () => {
  it.each([
    "广州市越秀区东风东路753号之二",
    "广东省广州市白云区石井街道8号",
    "上海市浦东新区张江路88号",
    "佛山市禅城区南庄镇季华西路128号",
  ])("accepts %s", (text) => {
    expect(isPlausibleAddress(text)).toBe(true);
  });

  it.each([
    "进行就近仓库发货，广州市白云区",
    "在哪里?怎么联系?-爱厂家",
    "天河区天河路12号",
    "广州市",
    "欢迎光临广州市天河区本店",
  ])("refuses %s", (text) => {
    expect(isPlausibleAddress(text)).toBe(false);
  });

  it("counts administrative levels the text names", () => {
    expect(namedRegionLevels("广东省广州市天河区")).toBe(3);
    expect(namedRegionLevels("广州市天河区")).toBe(2);
    expect(namedRegionLevels("天河区")).toBe(1);
  });
});
