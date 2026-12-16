import { describe, expect, it, vi } from "vitest";
import { ApifyClient, apifyConfiguration } from "../src/apify/client.ts";
import { Apify1688SearchSource, Apify1688WholesaleSource, ApifyAlibabaSource } from "../src/apify/adapters.ts";
const config = { token: "apify-secret-test", timeoutSeconds: 600, maxChargeUsd: 1 };
const json = (x: unknown) => new Response(JSON.stringify(x));
describe("Apify transport", () => {
  it("uses authenticated fixed endpoint and cost cap", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(json({ data: { id: "Run1", status: "RUNNING", defaultDatasetId: "Dataset1" } }));
    await new ApifyClient(config, transport).start("zen-studio~alibaba-scraper", {keywords:["lipstick"]});
    expect(transport).toHaveBeenCalledExactlyOnceWith("https://api.apify.com/v2/acts/zen-studio~alibaba-scraper/runs?timeout=600&maxTotalChargeUsd=1", expect.objectContaining({method:"POST", redirect:"error", headers:expect.objectContaining({Authorization:`Bearer ${config.token}`})}));
  });
  it("never retries ambiguous paid submission or exposes token", async () => {
    const transport = vi.fn<typeof fetch>().mockRejectedValue(new Error(config.token));
    await expect(new ApifyClient(config, transport).start("zen-studio~alibaba-scraper", {})).rejects.toThrow("AMBIGUOUS_SUBMIT");
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("treats malformed successful POST as ambiguous", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(json({ data: {} }));
    await expect(new ApifyClient(config, transport).start("zen-studio~alibaba-scraper", {})).rejects.toThrow("AMBIGUOUS_SUBMIT");
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("retries rate limited reads and preserves dataset offsets", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("", {status:429,headers:{"retry-after":"0"}})).mockResolvedValueOnce(json([{title:"a"}]));
    expect(await new ApifyClient(config, transport).items("Dataset1", 50, 20)).toEqual([{title:"a"}]);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[1]?.[0]).toContain("offset=50&limit=20");
  });
  it("fails authentication without retry or body logging", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response(config.token, {status:401}));
    await expect(new ApifyClient(config, transport).getRun("Run1")).rejects.toThrow("AUTH");
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("validates config and dataset envelope", async () => {
    expect(apifyConfiguration({})).toBeNull();
    expect(() => apifyConfiguration({APIFY_TOKEN:"token",APIFY_MAX_CHARGE_USD:"NaN"})).toThrow("CONFIG");
    await expect(new ApifyClient(config, vi.fn<typeof fetch>().mockResolvedValue(json({items:[]}))).items("Dataset1",0)).rejects.toThrow("SCHEMA");
  });
});
describe("actor-specific mappings", () => {
  it("maps automation-lab search and canonicalizes shop", () => {
    const a = new Apify1688SearchSource();
    expect(a.input({keyword:"口红",maxResults:20})).toEqual({keywords:["口红"],maxResults:20});
    expect(a.map({url:"https://detail.1688.com/offer/123.html?spm=a",title:"口红",supplierUrl:"https://factory.1688.com/page/offerlist.htm",supplierName:"Factory"})).toMatchObject({shopUrl:"https://factory.1688.com/",productUrl:"https://detail.1688.com/offer/123.html",supplierName:"Factory"});
  });
  it("wholesale only accepts offer URLs and preserves tiers/metadata", () => {
    const a = new Apify1688WholesaleSource();
    expect(a.input({keyword:"https://detail.1688.com/offer/123.html",maxResults:10})).toEqual({offerIds:["123"],includeSkuDetails:false});
    expect(() => a.input({keyword:"lipstick",maxResults:10})).toThrow("PRODUCT_URL");
    expect(a.map({detailUrl:"https://detail.1688.com/offer/123.html",title:"T",quantityPrices:[{quantityMin:10,price:2}],minOrderQuantity:10,supplier:{shopUrl:"https://winport.m.1688.com/page/index.html?memberId=b2b-1",companyName:"Factory",memberId:"b2b-1"}})).toMatchObject({moq:10,priceTiers:[{quantityMin:10,price:2}],supplierId:"b2b-1"});
  });
  it("maps Alibaba nested detail and supplier profile", () => {
    const a = new ApifyAlibabaSource();
    expect(a.map({product:{url:"https://www.alibaba.com/product-detail/a_123.html",title:"Lipstick",moq:"10 pieces"},supplier:{name:"Factory",country:"CN",profileUrl:"https://factory.en.alibaba.com/company_profile.html"},detail:{ladderPrices:[{min:10,price:"2"}]}})).toMatchObject({shopUrl:"https://factory.en.alibaba.com/",country:"CN",priceTiers:[{min:10,price:"2"}]});
  });
  it("keeps missing supplier unresolved and rejects unrelated product hosts", () => {
    const a = new Apify1688SearchSource();
    expect(a.map({url:"https://detail.1688.com/offer/123.html"}).shopUrl).toBeNull();
    expect(() => a.map({url:"https://blog.example/post"})).toThrow("PRODUCT_URL");
  });
});
it("preserves actual invoice totals and distinguishes missing cost from free", async()=>{
 const transport=vi.fn<typeof fetch>().mockResolvedValueOnce(json({data:{id:"Run1",status:"SUCCEEDED",usageTotalUsd:.505}})).mockResolvedValueOnce(json({data:{id:"Run1",status:"SUCCEEDED",usageTotalUsd:null}})).mockResolvedValueOnce(json({data:{id:"Run1",status:"SUCCEEDED",usageTotalUsd:0}}));
 const c=new ApifyClient(config,transport);
 expect((await c.getRun("Run1")).usageTotalUsd).toBe(.505);
 expect((await c.getRun("Run1")).usageTotalUsd).toBeNull();
 expect((await c.getRun("Run1")).usageTotalUsd).toBe(0);
});
