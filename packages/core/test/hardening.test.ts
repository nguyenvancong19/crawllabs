/** Regressions for review findings: prototype keys, hostile pages, hyphenated terms, bad dates. */
import { describe, expect, it } from "vitest";

import { extractRuleClaims } from "../src/extract-rules.ts";
import { decodeBingCk } from "../src/normalize/url.ts";
import { relevance } from "../src/relevance.ts";
import { ageYears, evaluate, validateCondition } from "../src/rules.ts";
import { TODAY, claim, pipelineCfg, targets } from "./fixtures.ts";
import type { SupplierContext } from "../src/rules.ts";

const ctx = (registry: SupplierContext["registry"] = null): SupplierContext => ({
  claims: [claim("founded", "成立于2018年", { group: "site:a.cn" })],
  record: {},
  verification: {},
  registry,
  targets,
  keywords: pipelineCfg.keywords,
  today: TODAY,
});

describe("rule operators are own keys only", () => {
  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])("rejects %s", (name) => {
    const condition = JSON.parse(`{"${name}": {}}`) as Record<string, unknown>;

    expect(() => validateCondition(condition)).toThrow(/Unknown rule operator/);
    expect(() => evaluate(condition, ctx())).toThrow(/Unknown rule operator/);
  });
});

describe("hostile pages", () => {
  it("stays linear on long whitespace runs after a label", () => {
    const started = performance.now();
    extractRuleClaims(`<p>电话${" ".repeat(50_000)}x</p><p>公司名称${" ".repeat(50_000)}</p>`);

    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("survives deeply nested JSON-LD and DOM", () => {
    const deepJson = `<script type="application/ld+json">${"[".repeat(20_000)}${"]".repeat(20_000)}</script>`;
    const deepDom = `${"<span>".repeat(3_000)}电话：020-87654321${"</span>".repeat(3_000)}`;

    expect(extractRuleClaims(deepJson)).toEqual([]);
    expect(extractRuleClaims(deepDom).map((c) => c.rawValue)).toEqual(["020-87654321"]);
  });

  it("quotes JSON-LD members verbatim", () => {
    const html =
      '<script type="application/ld+json">{"@type":"Store","name":"A中 \\"Q\\"","telephone":"020-1","offers":{"price": 12.50}}</script>' +
      '<script type="application/ld+json">{"@type":"Product","name":"P","offers":{"price": 12.50,"priceCurrency":"CNY"}}</script>';

    const claims = extractRuleClaims(html);

    expect(claims.find((c) => c.field === "company_name")?.quote).toBe('"name":"A中 \\"Q\\""');
    expect(claims.find((c) => c.field === "price_info")).toMatchObject({ rawValue: "P: 12.5 CNY", quote: '"price": 12.50' });
    for (const c of claims) expect(html).toContain(c.quote);
  });
});

describe("relevance terms", () => {
  const terms = { targetTerms: ["lancome-paris", ""], typeTerms: ["批发"], cityTerms: [] };

  it("accepts hyphenated terms and ignores empty ones", () => {
    expect(relevance("Lancome-Paris 批发", terms)).toBeCloseTo(0.8);
    expect(relevance("anything else", terms)).toBe(0);
  });
});

describe("dates", () => {
  it("treats an unparseable registry founding date as unknown", () => {
    const known = ageYears(ctx({ found: true, foundedDate: "2018/03/05" }));

    expect(known?.basis.claimId).not.toBeNull();
    expect(Number.isFinite(known?.years)).toBe(true);
  });
});

describe("bing click links", () => {
  const encoded = `a1${Buffer.from("https://a.cn/").toString("base64url")}`;

  it("only trusts bing.com and its subdomains", () => {
    expect(decodeBingCk(`https://www.bing.com/ck/a?u=${encoded}`)).toBe("https://a.cn/");
    expect(decodeBingCk(`https://evilbing.com/ck/a?u=${encoded}`)).toBeNull();
  });
});
