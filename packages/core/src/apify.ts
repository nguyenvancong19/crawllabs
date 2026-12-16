import { z } from "zod";
export const APIFY_SOURCES = ["apify_1688_search", "apify_1688_wholesale", "apify_alibaba"] as const;
export type ApifySource = typeof APIFY_SOURCES[number];
export const apifyRunSchema = z.object({
  browser_enrich: z.boolean().default(true),
  max_browser_shops: z.int().min(0).max(100).default(20),
  max_results: z.int().min(1).max(500).default(40),
  max_queries: z.int().min(1).max(20).default(3),
  product_urls: z.array(z.url()).max(100).default([]),
}).prefault({});
export type ApifyRunOptions = z.infer<typeof apifyRunSchema>;
export function apifyOptions(criteria: Readonly<Record<string, unknown>>): ApifyRunOptions {
  return apifyRunSchema.parse(criteria.apify);
}
export interface SupplierCandidate {
  source: ApifySource; productUrl: string; productTitle: string | null;
  shopUrl: string | null; supplierName: string | null; supplierId: string | null;
  country: string | null; moq: unknown; priceTiers: unknown;
  images: string[]; detail: unknown; metadata: Readonly<Record<string, unknown>>;
}
/** Do not collapse platform-hosted shops into the platform's domain. */
export function canonicalSupplierUrl(raw: string | null): string | null {
  if (!raw) return null;
  const u = URL.parse(raw.startsWith("//") ? `https:${raw}` : raw);
  if (!u || !["https:", "http:"].includes(u.protocol) || u.username || u.password || u.port) return null;
  const h = u.hostname.toLowerCase();
  if (h === "winport.m.1688.com") {
    const id = u.searchParams.get("memberId");
    if (id && /^[A-Za-z0-9_-]{1,100}$/.test(id)) return `https://winport.m.1688.com/page/index.html?memberId=${encodeURIComponent(id)}`;
    return null;
  }
  if (/^[a-z0-9-]+\.1688\.com$/.test(h) && !["www.1688.com", "detail.1688.com", "login.1688.com", "s.1688.com", "m.1688.com"].includes(h)) return `https://${h}/`;
  if (/^[a-z0-9-]+\.en\.alibaba\.com$/.test(h)) return `https://${h}/`;
  return null;
}

/** Persist a small supplier record; never retain the actor's entire supplier payload. */
export function selectApifyCandidate(c: SupplierCandidate): SupplierCandidate {
  const supplier = c.metadata.supplier && typeof c.metadata.supplier === "object" ? c.metadata.supplier as Record<string, unknown> : {};
  const text = (value: unknown) => typeof value === "string" && value.trim() ? value.trim().slice(0, 2000) : null;
  return { ...c, images: c.images.slice(0, 5), detail: null, metadata: { supplier: {
    legalName: text(supplier.legalCompanyName), businessType:text(supplier.businessType), identityName:text(supplier.identityName),
    address: text(supplier.address), phone: text(supplier.phone), email: text(supplier.email),
  } } };
}
export function missingApifyFields(c: SupplierCandidate): string[] {
  const supplier = c.metadata.supplier as Record<string, unknown> | undefined;
  return [!c.supplierName && "name", !c.shopUrl && "shop_url", !supplier?.legalName && "legal_name", !supplier?.address && "address", !supplier?.phone && !supplier?.email && "contact"].filter((v): v is string => !!v);
}

export interface AlibabaDecision { keep: boolean; code: string; reason: string }
/** Preserve mixed businesses; product-brand evidence and authorization are separate checks. */
export function alibabaResellerDecision(c: SupplierCandidate): AlibabaDecision {
  const s = c.metadata.supplier as Record<string, unknown> | undefined;
  if (!c.shopUrl || !c.supplierName) return {keep:false,code:"MISSING_SUPPLIER",reason:"Loại: thiếu tên hoặc URL shop nhà cung cấp."};
  const type = `${s?.businessType ?? ""}`;
  const identity = `${s?.identityName ?? ""}`;
  const trade = /\b(?:trading company|trader|wholesaler|wholesale|distributor|dealer|reseller|agent)\b|贸易|批发|经销|代理|分销/iu.test(type);
  const oem = /\b(?:OEM|ODM|private[\s-]*label|white[\s-]*label|contract manufactur(?:er|ing)|custom manufactur(?:er|ing))\b|代工|贴牌/iu;
  const title = (c.productTitle ?? "").replace(/\b(?:no|not|non)[\s-]+(?:OEM|ODM|private[\s-]*label)\b|非代工|非贴牌|不做代工/giu, "");
  // This result is an explicit custom-manufacturing offer, even if the seller also trades.
  if (oem.test(title)) return {keep:false,code:"MANUFACTURING",reason:"Loại sản phẩm: tiêu đề đang chào gia công OEM/ODM/nhãn riêng, không phải bằng chứng nguồn hàng brand có sẵn."};
  // A company that also trades can supply branded inventory: don't discard it for factory tags.
  if (!trade && oem.test(`${type} ${identity}`)) return {keep:false,code:"MANUFACTURING",reason:"Loại: hồ sơ công bố gia công OEM/ODM, chưa có bằng chứng loại hình thương mại/phân phối."};
  if (!trade) return {keep:true,code:"ROLE_UNVERIFIED",reason:"Giữ ứng viên có sản phẩm brand; chưa xác minh loại hình và khả năng cung cấp. Manufacturer/factory không tự động bị loại."};
  return {keep:true,code:"RESELLER_CANDIDATE",reason:"Giữ ứng viên thương mại, kể cả kiêm sản xuất/gia công; chưa xác minh chính hãng, ủy quyền hoặc cấp đại lý."};
}

/** Operator-facing receipt, separate from validated supplier profiles. */
export const apifyDiagnosticsSchema = z.object({
  version:z.literal(5), actor_run_id:z.string(), dataset_id:z.string(),
  received:z.int().nonnegative(), kept:z.int().nonnegative(), excluded:z.int().nonnegative(), invalid:z.int().nonnegative(),
  results:z.array(z.object({row:z.int().positive(),status:z.enum(["kept","excluded","invalid"]),code:z.string(),reason:z.string(),product_url:z.string().nullable(),shop_url:z.string().nullable(),title:z.string().nullable(),supplier_name:z.string().nullable()})).max(500),
});
export type ApifyDiagnostics = z.infer<typeof apifyDiagnosticsSchema>;
