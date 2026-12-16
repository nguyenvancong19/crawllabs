import { readFileSync } from "node:fs";

import { parse } from "yaml";
import { describe, expect, it } from "vitest";

import { relevanceTermsFor } from "../src/keywords.ts";
import { isGambling, serpDropReason, siteDropReason } from "../src/serp-filter.ts";
import { sourcesConfigSchema } from "../src/sources-config.ts";
import { pipelineCfg, targets } from "./fixtures.ts";

const shipped = sourcesConfigSchema.parse(parse(readFileSync(new URL("../../../config/defaults/sources.yaml", import.meta.url), "utf8"))).website.serp_filter;
const legacy = sourcesConfigSchema.parse({}).website.serp_filter;
const terms = relevanceTermsFor(pipelineCfg.keywords, targets);
const drop = (host: string, title: string, snippet = "", cfg = shipped) => serpDropReason({ host, title, snippet }, cfg, terms, false);

describe("search results that are never leads (customer runs 8, 10, 11)", () => {
  it.each([
    ["www.mingsheng-sports.com", "明升体育官网 - 买球APP", "gambling"],
    ["jn-sports.cn", "江南体育app下载", "gambling"],
    ["bet365.com", "雅诗兰黛", "gambling"],
    ["openai.com", "OpenAI 雅诗兰黛", "blocked_big_tech"],
    ["www.youtube.com", "YouTube TV 雅诗兰黛", "blocked_big_tech"],
    ["www.activision.com", "Activision 雅诗兰黛", "blocked_big_tech"],
    ["apkpure.com", "雅诗兰黛 APK", "blocked_app_game"],
    ["www.4399.com", "雅诗兰黛小游戏", "blocked_app_game"],
    ["poki.com", "Poki 雅诗兰黛", "blocked_app_game"],
    ["www.52pojie.cn", "雅诗兰黛 吾爱破解", "blocked_app_game"],
    ["www.zhipin.com", "雅诗兰黛招聘", "blocked_jobs"],
    ["www.liepin.com", "雅诗兰黛 销售", "blocked_jobs"],
    ["tieba.baidu.com", "雅诗兰黛吧", "blocked_forums_qa"],
    ["www.plcforum.uz.ua", "雅诗兰黛", "blocked_forums_qa"],
    ["www.interflora.co.uk", "Flower Knows 雅诗兰黛", "blocked_flowers_gifts"],
    ["www.arenaflowers.com", "雅诗兰黛 flowers", "blocked_flowers_gifts"],
    ["gift.cn", "雅诗兰黛 鲜花速递 送花上门", "blocked_title"],
    ["game.cn", "雅诗兰黛 换装 mod版 免费下载", "blocked_title"],
  ])("drops %s (%s) as %s", (host, title, reason) => {
    expect(drop(host, title)).toBe(reason);
  });

  it("drops English-only results and results that never name a target brand", () => {
    expect(drop("flowers.example.com", "Flower Knows bouquet delivery", "Fresh flowers")).toBe("no_chinese");
    expect(drop("gz-meizhuang.cn", "广州化妆品批发市场", "各类护肤品批发")).toBe("no_brand_mention");
  });

  it("keeps a wholesaler that names the brand", () => {
    expect(drop("gz-meizhuang.cn", "广州雅诗兰黛批发 - 美妆贸易有限公司", "专营雅诗兰黛小棕瓶，一件代发")).toBeNull();
    expect(drop("gz-meizhuang.cn", "雅诗兰黛产品资料下载 - 经典mod款 - 广州美妆", "雅诗兰黛批发")).toBeNull();
    expect(serpDropReason({ host: "b2b.baidu.com", title: "广州美妆", snippet: "" }, shipped, terms, true)).toBeNull();
  });

  it("blocks gambling even for config versions saved before the filter existed", () => {
    expect(drop("x.cn", "买球APP 雅诗兰黛", "", legacy)).toBe("gambling");
    expect(drop("openai.com", "OpenAI", "", legacy)).toBeNull();
    expect(isGambling("广州化妆品批发")).toBe(false);
  });

  it("checks the landing site after a redirect", () => {
    expect(siteDropReason("m.4399.com", "小游戏", shipped)).toBe("blocked_app_game");
    expect(siteDropReason("gz-meizhuang.cn", "联系我们 - 广州美妆贸易有限公司", shipped)).toBeNull();
  });
});
