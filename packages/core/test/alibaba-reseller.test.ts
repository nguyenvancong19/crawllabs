import { expect, it } from "vitest";
import { alibabaResellerDecision, selectApifyCandidate, type SupplierCandidate } from "../src/apify.ts";
import { recompute } from "../src/snapshot.ts";
import { TODAY, claim, pipelineCfg, targets } from "./fixtures.ts";
const candidate = (type: string, title = "Paula's Choice cleanser"): SupplierCandidate => ({source:"apify_alibaba",productUrl:"https://www.alibaba.com/product-detail/a_123.html",productTitle:title,shopUrl:"https://shop.en.alibaba.com/",supplierName:"Shop",supplierId:"1",country:"CN",moq:1,priceTiers:null,images:[],detail:null,metadata:{supplier:{businessType:type}}});
it.each(["OEM", "ODM", "Private Label", "White-label", "Custom Manufacturer"])("rejects manufacturing evidence %s",type=>{
 expect(alibabaResellerDecision(candidate(type)).keep).toBe(false);
});
it.each(["Trading Company", "Wholesaler", "Distributor", "经销商", "代理商"])("keeps reseller candidate %s without claiming tier-one status",type=>{
 expect(alibabaResellerDecision(candidate(type)).code).toBe("RESELLER_CANDIDATE");
});
it("does not infer reseller status from a search keyword or shop title",()=>{
 expect(alibabaResellerDecision(candidate("", "Paula's Choice wholesale distributor")).code).toBe("ROLE_UNVERIFIED");
 expect(alibabaResellerDecision(candidate("Trading Company", "OEM Paula's Choice cleanser")).code).toBe("MANUFACTURING");
});
it("checks structured factory identity and keeps selected evidence",()=>{
 const c=candidate("Trading Company");c.metadata={supplier:{businessType:"Trading Company",identityName:"Custom Manufacturer",policyText:"OEM"}};
 expect(alibabaResellerDecision(c).keep).toBe(true);
 expect((selectApifyCandidate(c).metadata.supplier as Record<string,unknown>).businessType).toBe("Trading Company");
});
it("Alibaba leads need brand claims in the current pipeline",()=>{
 const group="dir:alibaba:shop.en.alibaba.com";
 const claims=[claim("company_name","广州经销贸易有限公司",{group}),claim("supplier_url","https://shop.en.alibaba.com/",{group})];
 expect(recompute({claims,targets,today:TODAY},pipelineCfg).suppliers).toHaveLength(0);
 expect(recompute({claims:[...claims,claim("brands","estee_lauder",{group})],targets,today:TODAY},pipelineCfg).suppliers).toHaveLength(1);
});

it.each(["Manufacturer", "Factory", "Manufacturer,Trading Company", "OEM,Distributor"])("preserves brand-stock leads with business type %s",type=>{
 expect(alibabaResellerDecision(candidate(type)).keep).toBe(true);
});
it("does not reject branded stock only for OEM capability tags",()=>{
 const c=candidate("Trading Company");c.metadata={supplier:{businessType:"Trading Company",policyText:"OEM ODM private label",identityName:"Custom Manufacturer"}};
 expect(alibabaResellerDecision(c).keep).toBe(true);
 expect(alibabaResellerDecision(candidate("Distributor", "No OEM Paula's Choice cleanser")).keep).toBe(true);
});
