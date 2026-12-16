import { describe, expect, it } from "vitest";

import { planQueries, relevanceTermsFor, runQueryPacks } from "../src/keywords.ts";
import { relevance } from "../src/relevance.ts";
import { pipelineCfg, targets } from "./fixtures.ts";

const keywords = pipelineCfg.keywords;

describe("query packs (Bên A's keyword set)", () => {
  it("chooses the default packs of the run's city, best priority first", () => {
    const packs = runQueryPacks(keywords, "guangzhou");

    expect(packs).toEqual(["guangzhou", "intl_premium", "multi_brand_trade", "supply_chain", "stock_china"]);
    expect(packs).not.toContain("duty_free_parallel");
    expect(packs).not.toContain("hangzhou");
  });

  it("gives a district of Guangzhou the Guangzhou pack", () => {
    expect(runQueryPacks(keywords, "440106")[0]).toBe("guangzhou");
    expect(runQueryPacks(keywords, "330106")).not.toContain("guangzhou");
  });

  it("takes only the packs a run asked for, and never another city's", () => {
    expect(runQueryPacks(keywords, "guangzhou", ["excess_stock", "hangzhou"])).toEqual(["excess_stock"]);
  });

  it("runs pack queries verbatim on search engines, after the customer's own and before brand templates", () => {
    const planned = planQueries({
      keywords, targets, sources: ["baidu", "alibaba1688"], extraKeywords: ["雅诗兰黛 批发"],
      queryPacks: ["guangzhou", "intl_premium"], unlimitedSerpQueries: true,
    });
    const baidu = planned.filter((q) => q.source === "baidu");

    expect(baidu[0]).toMatchObject({ origin: "extra", text: "雅诗兰黛 批发" });
    expect(baidu[1]).toMatchObject({ origin: "pack", text: "广州 欧美大牌护肤品 批发 公司" });
    expect(baidu.filter((q) => q.origin === "pack")).toHaveLength(30);
    expect(baidu.findIndex((q) => q.origin === "template")).toBeGreaterThan(baidu.findLastIndex((q) => q.origin === "pack"));
    expect(planned.filter((q) => q.source === "alibaba1688").every((q) => q.origin !== "pack")).toBe(true);
  });

  it("keeps a pack query's results that name no brand but are about international cosmetics", () => {
    const text = "广州某某国际贸易 欧美大牌护肤品批发 一手货源";

    expect(relevance(text, relevanceTermsFor(keywords, targets))).toBe(0);
    expect(relevance(text, relevanceTermsFor(keywords, targets, "pack"))).toBeGreaterThan(0);
  });
});
