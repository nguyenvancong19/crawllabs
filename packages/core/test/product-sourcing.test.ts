import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { readFileSync } from "node:fs";
import { keywordsConfigSchema } from "../src/config.ts";
import { runKeywords } from "../src/run-keywords.ts";
import { planQueries } from "../src/keywords.ts";
import { relevanceTermsFor } from "../src/keywords.ts";
const base = keywordsConfigSchema.parse(parse(readFileSync(new URL("../../../config/defaults/keywords.yaml",import.meta.url),"utf8")));
describe("product sourcing isolated from brand presets", () => {
  it("generates generic and Chinese product queries without cosmetics or configured brand terms", () => {
    const brandKeys=["product:Đèn LED"];
    const keywords=runKeywords(base,brandKeys,[],{product_type:"Đèn LED",product_terms:["LED lighting","LED灯"],description:"Vỏ nhôm, 1000 chiếc"});
    expect(Object.keys(keywords.brands)).toEqual(brandKeys);
    expect(keywords.query_packs).toEqual({});
    expect(keywords.supplier_types.oem).toBeDefined();
    const targets={brandKeys,cityKey:Object.keys(base.cities)[0]!,supplierTypes:["oem"]};
    const queries=planQueries({keywords,targets,sources:["bing_cn"],maxQueriesPerSource:20});
    expect(queries.length).toBeGreaterThan(0);
    expect(JSON.stringify(queries)).toContain("LED灯");
    expect(JSON.stringify(queries)).not.toMatch(/迪奥|化妆品|雅诗兰黛|彩妆/);
    expect(relevanceTermsFor(keywords,targets).targetTerms).toContain("LED灯");
    expect(Object.keys(base.brands).length).toBeGreaterThan(1);
  });
  it("rejects product requests without validated criteria",()=>{
    expect(()=>runKeywords(base,["product:LED"],[])).toThrow();
  });
  it("preserves legacy brand searches",()=>{
    expect(runKeywords(base,["dior"]).brands.dior?.name_cn).toBe("迪奥");
  });
});
