import { describe, expect, it } from "vitest";

import { estimateTokens, prepareExtractInput } from "../src/extract-input.ts";
import { extractionSchema } from "../src/extraction.ts";
import { brandKeyOf, extractionToClaims } from "../src/extraction-claims.ts";
import { pageSignalClaims } from "../src/page-signals.ts";
import { finalRunStatus, isPipelineIdle, type PipelineState } from "../src/run-outcome.ts";
import { pipelineCfg } from "./fixtures.ts";

const keywords = pipelineCfg.keywords;

describe("prepareExtractInput", () => {
  it("counts CJK characters as one token each", () => {
    expect(estimateTokens("雅诗兰黛")).toBe(4);
    expect(estimateTokens("abcdefgh")).toBe(2);
  });

  it("returns the text unchanged when it fits", () => {
    expect(prepareExtractInput("a\nb", 100)).toBe("a\nb");
  });

  it("keeps contact and brand lines first, in page order", () => {
    const filler = (n: number) => `新闻资讯第${n}条内容内容内容内容内容`;
    const text = [filler(1), "联系电话：020-87654321", filler(2), "专营兰蔻产品", filler(3), "地址：广州市越秀区"].join("\n");
    const out = prepareExtractInput(text, 40, ["兰蔻"]);
    expect(out.split("\n")).toEqual(["联系电话：020-87654321", "专营兰蔻产品", "地址：广州市越秀区"]);
    expect(estimateTokens(out)).toBeLessThanOrEqual(40);
  });

  it("clips a single over-long line instead of sending nothing", () => {
    const out = prepareExtractInput("联".repeat(100), 10);
    expect(out).toBe("联".repeat(10));
  });
});

describe("extractionToClaims", () => {
  it("maps brand mentions to keys and keeps whole words only", () => {
    expect(brandKeyOf("雅诗兰黛小棕瓶", keywords)).toBe("estee_lauder");
    expect(brandKeyOf("LANCOME", keywords)).toBe("lancome");
    expect(brandKeyOf("EL 精华", keywords)).toBe("estee_lauder");
    expect(brandKeyOf("Elizabeth Arden", keywords)).toBeNull();
    expect(brandKeyOf("HOTEL", keywords)).toBeNull();
  });

  it("turns quoted fields into claims with the claim vocabulary", () => {
    const extraction = extractionSchema.parse({
      is_relevant: true,
      company_name: { value: "广州某某贸易有限公司", quote: "广州某某贸易有限公司" },
      phones: [{ value: "020-87654321", quote: "电话：020-87654321" }],
      wechat_ids: [{ value: "gz_beauty", quote: "微信：gz_beauty" }],
      brands: [
        { value: "兰蔻", quote: "专营兰蔻" },
        { value: "资生堂", quote: "资生堂" },
      ],
      moq: { value: " ", quote: "起批" },
    });
    const claims = extractionToClaims(extraction, keywords);
    expect(claims.map((c) => [c.field, c.normValue])).toEqual([
      ["company_name", null],
      ["phone", "+862087654321"],
      ["wechat", "gz_beauty"],
      ["brands", "lancome"],
      ["brands", null],
    ]);
    expect(claims[4]!.attrs).toEqual({ known_brand: false });
    expect(claims[1]!.quote).toBe("电话：020-87654321");
  });

  it("returns nothing for an irrelevant page", () => {
    const extraction = extractionSchema.parse({ is_relevant: false, company_name: { value: "知乎", quote: "知乎" } });
    expect(extractionToClaims(extraction, keywords)).toEqual([]);
  });
});

describe("run outcome", () => {
  const idle: PipelineState = { queriesActive: 0, queriesWaitingHuman: 0, queriesBlocked: 0, queriesSkippedBudget: 0, extractSkippedBudget: 0, hitsPending: 0, extractPending: 0, openHumanTasks: 0 };

  it("is idle only when nothing is left to discover, fetch, extract or hand to a person", () => {
    expect(isPipelineIdle(idle)).toBe(true);
    for (const key of ["queriesActive", "queriesWaitingHuman", "hitsPending", "extractPending", "openHumanTasks"] as const) {
      expect(isPipelineIdle({ ...idle, [key]: 1 })).toBe(false);
    }
    expect(isPipelineIdle({ ...idle, queriesBlocked: 2 })).toBe(true);
  });

  it("ends with pending work when a source was blocked or out of budget", () => {
    expect(finalRunStatus(idle)).toBe("completed");
    expect(finalRunStatus({ ...idle, queriesBlocked: 1 })).toBe("completed_with_pending");
    expect(finalRunStatus({ ...idle, queriesSkippedBudget: 1 })).toBe("completed_with_pending");
    expect(finalRunStatus({ ...idle, extractSkippedBudget: 3 })).toBe("completed_with_pending");
  });
});

describe("page signals without an LLM", () => {
  it("claims target brands, wholesale wording and the title's company name with verbatim quotes", () => {
    const text = "欢迎光临\n本公司专营雅诗兰黛小棕瓶、兰蔻小黑瓶，一件代发，量大批发价优\n联系电话：020-87654321";
    const claims = pageSignalClaims("广州美妆贸易有限公司 - 化妆品批发", text, keywords);
    expect(claims.map((c) => [c.field, c.normValue ?? c.rawValue])).toEqual(
      expect.arrayContaining([
        ["brands", "estee_lauder"],
        ["brands", "lancome"],
        ["wholesale_signals", "批发"],
        ["wholesale_signals", "一件代发"],
        ["company_name", "广州美妆贸易有限公司"],
      ]),
    );
    for (const claim of claims) expect(`广州美妆贸易有限公司 - 化妆品批发\n${text}`).toContain(claim.quote);
    for (const claim of claims) expect(claim.quote.toLowerCase()).toContain(claim.rawValue.toLowerCase());
  });

  it("finds nothing on an unrelated page", () => {
    expect(pageSignalClaims("Wikipedia", "The free encyclopedia\nHotel booking", keywords)).toEqual([]);
  });

  const signals = (text: string) => pageSignalClaims(null, text, keywords).map((c) => [c.field, c.normValue ?? c.rawValue]);

  it.each([
    ["雅诗兰黛小棕瓶同款空瓶批发", "packaging"],
    ["雅诗兰黛口红管 包材定制", "packaging"],
    ["雅诗兰黛同款精华灌装机", "equipment"],
    ["小棕瓶精华原料供应", "raw_material"],
    ["自制雅诗兰黛面霜教程", "instruction"],
    ["Estee Lauder empty bottles wholesale", "packaging"],
  ])("reads %s as a brand next to the wrong kind of product (%s)", (text, kind) => {
    expect(signals(text)).toEqual(expect.arrayContaining([["wrong_form", kind]]));
    expect(signals(text)).not.toEqual(expect.arrayContaining([["brands", "estee_lauder"]]));
  });

  it.each(["雅诗兰黛小棕瓶正品批发", "雅诗兰黛小棕瓶 新配方 现货", "专营雅诗兰黛、兰蔻护肤品"])("keeps %s as a brand mention", (text) => {
    expect(signals(text)).toEqual(expect.arrayContaining([["brands", "estee_lauder"]]));
    expect(signals(text).some(([field]) => field === "wrong_form")).toBe(false);
  });

  it("judges each sentence on its own", () => {
    const claims = signals("本公司提供灌装机。专营雅诗兰黛正品护肤品；另售雅诗兰黛同款空瓶");
    expect(claims).toEqual(expect.arrayContaining([["brands", "estee_lauder"], ["wrong_form", "packaging"]]));
    expect(claims.filter(([field]) => field === "wrong_form")).toHaveLength(1);
  });
});
