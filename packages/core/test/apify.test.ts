import { describe, expect, it } from "vitest";
import { selectApifyCandidate, missingApifyFields, canonicalSupplierUrl } from "../src/apify.ts";
import { DEFAULT_DEDUP } from "../src/config.ts";
import { clusterMentions } from "../src/dedup.ts";
import { claim } from "./fixtures.ts";
describe("supplier shop identity", () => {
  it("merges Nexscope and Apify by canonical shop while retaining both claims", () => {
    const claims = [claim("1688.shop_url","https://factory.1688.com/page/offerlist.htm",{group:"nexscope:a"}),claim("supplier_url","https://factory.1688.com/?spm=b",{group:"apify:a"})];
    const result = clusterMentions(claims, DEFAULT_DEDUP);
    expect(result).toHaveLength(1);expect(result[0]?.claims).toHaveLength(2);
  });
  it("never merges different mobile shops by common host", () => {
    const result = clusterMentions(["a","b"].map(id=>claim("supplier_url",`https://winport.m.1688.com/page/index.html?memberId=${id}`,{group:id})), DEFAULT_DEDUP);
    expect(result).toHaveLength(2);
    expect(canonicalSupplierUrl("https://www.1688.com")).toBeNull();
  });
  it("respects conflicting legal identifiers despite matching shop", () => {
    const result = clusterMentions([claim("supplier_url","https://factory.en.alibaba.com",{group:"a"}),claim("supplier_url","https://factory.en.alibaba.com",{group:"b"}),claim("uscc","91350100M000100Y43",{group:"a"}),claim("uscc","91440101MA59TNF34Q",{group:"b"})],DEFAULT_DEDUP);
    expect(result).toHaveLength(2);expect(result.every(c=>c.dedupConflict)).toBe(true);
  });
});

it("keeps only requested supplier fields and detects gaps for browser enrichment", () => {
  const selected = selectApifyCandidate({source:"apify_1688_search", productUrl:"https://detail.1688.com/offer/1.html", productTitle:"Lipstick", shopUrl:"https://factory.1688.com/",supplierName:"Factory",supplierId:"1",country:"CN",moq:10,priceTiers:null,images:Array(10).fill("https://cdn.example/a.jpg"),detail:{irrelevant:"huge"},metadata:{supplier:{legalCompanyName:"Factory Ltd",address:"Road",phone:"123",unrelated:"discard"}}});
  expect(selected.images).toHaveLength(5);
  expect(selected.detail).toBeNull();
  expect(JSON.stringify(selected)).not.toContain("discard");
  expect(missingApifyFields(selected)).toEqual([]);
  expect(missingApifyFields({...selected,supplierName:null, metadata:{supplier:{}}})).toEqual(["name","legal_name","address","contact"]);
});
