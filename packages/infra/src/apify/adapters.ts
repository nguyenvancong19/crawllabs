import {
  canonicalSupplierUrl,
  type ApifySource,
  type SupplierCandidate,
} from "@sourcinghub/core";
import { ApifyError } from "./client.ts";
export interface DiscoveryInput {
  keyword: string;
  maxResults: number;
}
export interface ISupplierDiscoverySource {
  readonly key: ApifySource;
  readonly actor: string;
  input(request: DiscoveryInput): unknown;
  map(raw: unknown): SupplierCandidate;
}
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, 4000) : null;
function productUrl(raw: unknown, platform: "1688" | "alibaba"): string {
  const text = str(raw);
  const u = text
    ? URL.parse(text.startsWith("//") ? `https:${text}` : text)
    : null;
  if (
    !u ||
    u.username ||
    u.password ||
    u.port ||
    !["http:", "https:"].includes(u.protocol)
  )
    throw new ApifyError("PRODUCT_URL");
  if (
    platform === "1688" &&
    u.hostname === "detail.1688.com" &&
    /^\/offer\/\d+\.html$/.test(u.pathname)
  )
    return `https://detail.1688.com${u.pathname}`;
  if (
    platform === "alibaba" &&
    u.hostname === "www.alibaba.com" &&
    u.pathname.startsWith("/product-detail/")
  )
    return `https://www.alibaba.com${u.pathname}`;
  throw new ApifyError("PRODUCT_URL");
}
function base(
  raw: unknown,
  source: ApifySource,
  platform: "1688" | "alibaba",
  url: unknown,
  title: unknown,
  shop: unknown,
  name: unknown,
  id: unknown,
): SupplierCandidate {
  const d = obj(raw);
  return {
    source,
    productUrl: productUrl(url, platform),
    productTitle: str(title),
    shopUrl: canonicalSupplierUrl(str(shop)),
    supplierName: str(name),
    supplierId:
      str(id) ??
      (typeof id === "number" && Number.isSafeInteger(id) ? String(id) : null),
    country: null,
    moq: null,
    priceTiers: null,
    images: [],
    detail: null,
    metadata: { supplier: obj(d.supplier) },
  };
}
export class Apify1688SearchSource implements ISupplierDiscoverySource {
  readonly key = "apify_1688_search";
  readonly actor = "automation-lab~1688-scraper";
  input(r: DiscoveryInput) {
    return { keywords: [r.keyword], maxResults: r.maxResults };
  }
  map(raw: unknown) {
    const d = obj(raw);
    const c = base(
      raw,
      this.key,
      "1688",
      d.url,
      d.title,
      d.supplierUrl,
      d.supplierName,
      d.supplierId,
    );
    return {
      ...c,
      moq: d.moq ?? null,
      priceTiers: d.priceCny ?? null,
      images: images(d.imageUrls),
      detail: d.unit ?? null,
    };
  }
}
export class Apify1688WholesaleSource implements ISupplierDiscoverySource {
  readonly key = "apify_1688_wholesale";
  readonly actor = "zen-studio~1688-wholesale-scraper";
  input(r: DiscoveryInput) {
    const url = productUrl(r.keyword, "1688");
    return {
      offerIds: [url.match(/\/offer\/(\d+)\.html$/)![1]],
      includeSkuDetails: false,
    };
  }
  map(raw: unknown) {
    const d = obj(raw),
      s = obj(d.supplier);
    const c = base(
      raw,
      this.key,
      "1688",
      d.detailUrl,
      d.title,
      s.shopUrl,
      s.companyName,
      s.memberId,
    );
    return {
      ...c,
      moq: d.minOrderQuantity ?? null,
      priceTiers: d.quantityPrices ?? null,
      images: images(d.images),
      detail: { attributes: d.attributes ?? null, price: d.price ?? null },
      metadata: { supplier: s },
    };
  }
}
export class ApifyAlibabaSource implements ISupplierDiscoverySource {
  readonly key = "apify_alibaba";
  readonly actor = "zen-studio~alibaba-scraper";
  input(r: DiscoveryInput) {
    return {
      keywords: [r.keyword],
      maxResults: r.maxResults,
      resultType: "products",
      includeReviews: false,
      includeSupplierReport: false,
    };
  }
  map(raw: unknown) {
    const d = obj(raw),
      p = obj(d.product),
      s = obj(d.supplier);
    const c = base(
      raw,
      this.key,
      "alibaba",
      p.url,
      p.title,
      s.homeUrl ?? s.profileUrl ?? obj(obj(d.detail).seller).homeUrl,
      s.name ?? obj(obj(d.detail).seller).companyName,
      s.companyId,
    );
    return {
      ...c,
      country: str(s.country),
      moq: p.moq ?? null,
      images: images(p.images),
      priceTiers: obj(d.detail).ladderPrices ?? null,
      detail: obj(d.detail),
      metadata: {
        supplier: {
          ...s,
          businessType:
            obj(obj(d.detail).seller).businessType ??
            obj(s.profile).businessType ??
            s.businessType,
          identityName: obj(obj(d.companyProfile).authIdentityInfo)
            .identityName,
          address: obj(d.companyProfile).supplierOperationalAddress,
          policyText: JSON.stringify({
            title: p.title,
            businessType:
              obj(obj(d.detail).seller).businessType ??
              obj(s.profile).businessType ??
              s.businessType,
            identity: obj(d.companyProfile).authIdentityInfo,
            tags: s.tagList,
            customization: obj(d.detail).customizationOptions,
          }).slice(0, 12000),
        },
      },
    };
  }
}
function images(v: unknown): string[] {
  return Array.isArray(v)
    ? v
        .filter(
          (s): s is string => typeof s === "string" && /^https?:\/\//.test(s),
        )
        .slice(0, 100)
    : [];
}
export function apifyAdapters(): ReadonlyMap<string, ISupplierDiscoverySource> {
  return new Map(
    [
      new Apify1688SearchSource(),
      new Apify1688WholesaleSource(),
      new ApifyAlibabaSource(),
    ].map((a) => [a.key, a]),
  );
}
