/**
 * Company-search response mapping adapted from 1688-cli (MIT, nobodyjack).
 * Upstream commit: 5585466a2e5acf4dec7079048daf26533cac8ba2.
 * See third-party/1688-cli-LICENSE.txt. Browser ownership stays with CrawlLabs.
 */
import { assess1688Keyword, type Search1688Identity, type Search1688Match } from "../../../packages/core/src/alibaba1688-identity.ts";
import type { Page, Response } from "playwright-core";

export interface SupplierOfferPreview {
  offerId: string | null;
  title: string;
  url: string | null;
  price: { text: string | null; value: number | null };
  unit: string | null;
  image: string | null;
  bookedCount: number | null;
  saleQuantity: number | null;
  quantitySumMonth: number | null;
  brief: string | null;
}

export interface SupplierSearchSupplier {
  companyName: string;
  loginId: string | null;
  memberId: string | null;
  enterpriseId: string | null;
  realUserId: string | null;
  companyId: string | null;
  shopUrl: string | null;
  factoryCardUrl: string | null;
  domainUri: string | null;
  location: {
    province: string | null;
    city: string | null;
    address: string | null;
    latitude: number | null;
    longitude: number | null;
  };
  productionService: string | null;
  businessMode: string | null;
  tp: {
    memberLevel: string | null;
    serviceYears: number | null;
    tpNum: number | null;
  };
  factory: {
    isFactory: boolean;
    factoryTag: string | null;
    factoryLevel: string | null;
    shiliFactory: boolean;
    shiliCompany: boolean;
    superFactory: boolean;
    businessInspection: boolean;
    factoryInspection: boolean;
    qiJianCompany: boolean;
    safePurchase: boolean;
    trust: boolean;
  };
  service: {
    compositeScore: number | null;
    wwResponseRate: number | null;
    repeatRate: number | null;
    complianceRate: number | null;
  };
  demand: {
    payOrderCount3m: number | null;
    payAmount3m: number | null;
    fuzzyPayAmount3m: string | null;
    saleQuantity3m: number | null;
    memberBookedCount: number | null;
  };
  tags: string[];
  offersPreview: SupplierOfferPreview[];
}

export interface SupplierSearchServiceData {
  suppliers: SupplierSearchSupplier[];
  pageCount: number | null;
  docsReturn: number | null;
  code: number | null;
  message: string | null;
  requestId: string | null;
  pageName: string | null;
  rtTime: number | null;
}


export interface CompanySearchSpec { keyword: string; page: number; identity?: Search1688Identity }
const SERVICE = "companySearchBusinessService";
const MAX_BYTES = 4 * 1024 * 1024;
const norm = (value: string) => value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

/** URLSearchParams loses GBK bytes; decode the original value before comparing. */
export function decodeKeyword(value: string): string {
  const input = value.replace(/\+/g, " ");
  try { return decodeURIComponent(input); } catch {
    const bytes: number[] = [];
    for (let i = 0; i < input.length; i++) {
      if (input[i] === "%" && /^[a-f0-9]{2}$/i.test(input.slice(i + 1, i + 3))) {
        bytes.push(parseInt(input.slice(i + 1, i + 3), 16)); i += 2;
      } else bytes.push(...new TextEncoder().encode(input[i]!));
    }
    return new TextDecoder("gb18030", { fatal: true }).decode(Uint8Array.from(bytes));
  }
}
/** Only company-search services on 1688; never ingest arbitrary analytics responses. */
function companyEndpoint(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password && !u.port
      && (u.hostname === "1688.com" || u.hostname.endsWith(".1688.com"))
      && u.pathname !== "/company/company_search.htm"
      && (/company.*search|search.*company|supplier.*search/i.test(u.pathname)
        || [u.searchParams.get("service"), u.searchParams.get("api")].some(value => value?.includes(SERVICE)));
  } catch { return false; }
}

/** Read only identity fields; nested form/JSON envelopes are bounded and never logged. */
function requestIdentity(url: string, postData?: string | null) {
  const keywords: string[] = [], pages: string[] = [];
  const add = (key: string, value: unknown) => {
    if ((key === "keywords" || key === "keyword") && typeof value === "string") keywords.push(norm(value));
    if ((key === "beginPage" || key === "page" || key === "pageNo") && (typeof value === "string" || typeof value === "number")) pages.push(String(value));
  };
  let nodes = 0;
  const visit = (input: unknown, depth: number): void => {
    if (depth > 5 || ++nodes > 150) return;
    if (typeof input === "string") {
      if (input.length > 65536) return;
      try { visit(JSON.parse(input), depth + 1); return; } catch { /* form below */ }
      if (!input.includes("=")) return;
      for (const pair of input.split("&").slice(0, 100)) {
        const split = pair.indexOf("="); if (split < 0) continue;
        const key = decodeKeyword(pair.slice(0, split)), value = decodeKeyword(pair.slice(split + 1));
        add(key, value);
        if (["data", "params", "variables", "request"].includes(key)) visit(value, depth + 1);
      }
    } else if (input && typeof input === "object" && !Array.isArray(input)) {
      for (const [key, value] of Object.entries(input).slice(0, 100)) {
        add(key, value);
        if (["data", "params", "variables", "request"].includes(key)) visit(value, depth + 1);
      }
    }
  };
  visit(new URL(url).search.slice(1), 0);
  if (postData) visit(postData, 0);
  return { keywords, pages };
}
function requestMatchReason(url: string, spec: CompanySearchSpec, postData?: string | null): string {
  if (!companyEndpoint(url)) return "not_company_service";
  try {
    const identity = requestIdentity(url, postData);
    if (!identity.keywords.length) return "missing_keyword";
    if (!identity.keywords.every(keyword => assess1688Keyword(spec.keyword, keyword, spec.identity) !== "different")) return "different_keyword";
    if (!(identity.pages.length ? identity.pages.every(page => Number(page) === spec.page) : spec.page === 1)) return "different_or_missing_page";
    return "matched";
  } catch { return "unreadable_identity"; }
}
export function companyRequestMatches(url: string, spec: CompanySearchSpec, postData?: string | null): boolean {
  return requestMatchReason(url, spec, postData) === "matched";
}

export function companyPageMatches(url: string, spec: CompanySearchSpec): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.hostname !== "s.1688.com" || u.pathname !== "/company/company_search.htm") return false;
    const identity = requestIdentity(url);
    return identity.keywords.length > 0 && identity.keywords.every(keyword => assess1688Keyword(spec.keyword, keyword, spec.identity) !== "different")
      && (identity.pages.length ? identity.pages.every(page => Number(page) === spec.page) : spec.page === 1);
  } catch { return false; }
}

export interface CompanyDiagnostics {
  method: "network" | "dom" | null;
  keyword_comparisons?: { expected: string; actual: string; match: Search1688Match }[];
  data_endpoints?: string[];
  service_responses: number;
  matched_responses: number;
  mismatched_responses: number;
  invalid_responses: number;
  failed_requests: number;
  dom_cards: number;
  dom_links: number;
  dom_status: "not_checked" | "cards" | "unreadable" | "wrong_target" | "wrong_page";
  endpoints: { endpoint: string; status: number; matched: boolean; match_reason?: string; parameter_source?: string }[];
}
export function diagnosticSummary(d: CompanyDiagnostics): string {
  return `Chẩn đoán: service=${d.service_responses}, khớp=${d.matched_responses}, khác mục tiêu=${d.mismatched_responses}, payload lỗi=${d.invalid_responses}, request lỗi=${d.failed_requests}, DOM=${d.dom_status}, thẻ=${d.dom_cards}, link=${d.dom_links}; từ khóa=${JSON.stringify(d.keyword_comparisons ?? [])}; data endpoints=${d.data_endpoints?.join(", ") || "chưa thấy"}; endpoint=${d.endpoints.map(e => `${e.endpoint} [${e.status}, ${e.match_reason ?? (e.matched ? "khớp" : "không khớp")}]`).join("; ") || "chưa thấy service"}`;
}
export function parseCompanySearchServiceText(text: string): SupplierSearchServiceData {
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error("Company payload vượt 4 MiB");
  const root = asRecord(parseJsonLike(text));
  const topData = asRecord(root?.data);
  const payload = asRecord(topData?.data);
  const code = toNumber(topData?.code);
  if (code !== 200 && code !== 0) throw new Error("Company service không trả mã thành công");
  if (!Array.isArray(payload?.companyWithOfferLists)) throw new Error("Thiếu companyWithOfferLists");
  const suppliers = payload.companyWithOfferLists.map(mapSupplierWrapper).filter((s): s is SupplierSearchSupplier => s !== null);
  if (payload.companyWithOfferLists.length && !suppliers.length) throw new Error("Không đọc được định dạng công ty");
  return { suppliers, pageCount: toNumber(payload.pageCount), docsReturn: toNumber(payload.docsReturn),
    code, message: toStringOrNull(topData?.msg), requestId: toStringOrNull(root?.requestId),
    pageName: toStringOrNull(root?.pageName), rtTime: toNumber(root?.rtTime) };
}

/** Scoped to this Page + exact keyword/page. No global browser, cookies, daemon or retries. */
export function captureCompanySearch(page: Page, spec: CompanySearchSpec) {
  let disposed = false;
  let value: SupplierSearchServiceData | null = null;
  let error: string | null = null;
  const diagnostics: CompanyDiagnostics = { method: null, service_responses: 0, matched_responses: 0, mismatched_responses: 0,
    invalid_responses: 0, failed_requests: 0, dom_cards: 0, dom_links: 0, dom_status: "not_checked", endpoints: [], data_endpoints: [], keyword_comparisons: [] };
  const pending = new Set<Promise<void>>();
  const receive = async (response: Response) => {
    const u = new URL(response.url());
    const ownHost = u.protocol === "https:" && !u.username && !u.password && !u.port && (u.hostname === "1688.com" || u.hostname.endsWith(".1688.com"));
    if (!ownHost) return;
    // Ignore frames/widgets; identity and capture belong to this top-level page only.
    const request = typeof response.request === "function" ? response.request() : null;
    try { if (request && request.frame() !== page.mainFrame()) return; } catch { return; }
    const endpoint = u.hostname + u.pathname.split("/").map(part => /^[a-zA-Z_.-]{1,80}$/.test(part) ? part : part ? "[segment]" : "").join("/");
    const resource = request && typeof request.resourceType === "function" ? request.resourceType() : "";
    if (["xhr", "fetch"].includes(resource) && diagnostics.data_endpoints!.length < 15 && !diagnostics.data_endpoints!.includes(endpoint)) diagnostics.data_endpoints!.push(endpoint);
    if (resource === "document" || !companyEndpoint(response.url())) return;
    const postData = request?.postData();
    try {
      for (const actual of requestIdentity(response.url(), postData).keywords.slice(0, 3)) {
        if (diagnostics.keyword_comparisons!.length >= 6) break;
        const safe = (text: string) => Array.from(text).filter(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127).join("").slice(0, 150);
        diagnostics.keyword_comparisons!.push({ expected: safe(spec.keyword), actual: safe(actual), match: assess1688Keyword(spec.keyword, actual, spec.identity) });
      }
    } catch { /* identity is unreadable, retain only the match reason */ }
    const matchReason = requestMatchReason(response.url(), spec, postData);
    const matches = matchReason === "matched";
    diagnostics.service_responses++;
    if (diagnostics.endpoints.length < 12) {
      // No query values, body, headers, cookies, tokens, or company contents in diagnostics.
      const urlIdentity = requestIdentity(response.url());
      const parameterSource = urlIdentity.keywords.length ? postData ? "url+body" : "url" : postData ? "body" : "missing";
      diagnostics.endpoints.push({ endpoint, status: response.status(), matched: matches, match_reason: matchReason, parameter_source: parameterSource });
    }
    if (!matches) { diagnostics.mismatched_responses++; return; }
    diagnostics.matched_responses++;
    try {
      if (response.status() >= 400) throw new Error("service HTTP error");
      const length = Number(response.headers()["content-length"] ?? 0);
      if (length > MAX_BYTES) throw new Error("oversize");
      const body = await response.text();
      if (disposed) return;
      const parsed = parseCompanySearchServiceText(body);
      if (!value || parsed.suppliers.length > value.suppliers.length) value = parsed;
    } catch { if (!disposed) { diagnostics.invalid_responses++; error = "Response company search khớp mục tiêu nhưng HTTP/định dạng/kích thước không hợp lệ"; } }
  };
  const onResponse = (response: Response) => {
    if (disposed) return;
    const promise = receive(response).catch(() => { if (!disposed) { diagnostics.invalid_responses++; error = "Không đọc được response company search"; } });
    pending.add(promise);
    void promise.finally(() => pending.delete(promise));
  };
  const onFailed = (request: { url(): string }) => {
    if (!disposed && companyEndpoint(request.url())) diagnostics.failed_requests++;
  };
  page.on("response", onResponse);
  page.on("requestfailed", onFailed);
  return {
    data: () => value,
    error: () => error,
    diagnostics: () => structuredClone(diagnostics),
    async settle() { await Promise.all([...pending]); },
    dispose() { disposed = true; page.off("response", onResponse); page.off("requestfailed", onFailed); },
  };
}

const PORTALS = /^(?:www|s|search|detail|work|login|passport|member|cbu|sale|page|m|winport|buy|cart)\./;
function shopUrl(value: string | null): string | null {
  try {
    const u = new URL(value ?? "");
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port || !/^[a-z0-9-]+\.1688\.com$/i.test(u.hostname) || PORTALS.test(u.hostname)) return null;
    return `https://${u.hostname}/`;
  } catch { return null; }
}
/** Each context comes from one company record only; no page-wide brand borrowing. */
export function companyLinks(data: SupplierSearchServiceData) {
  return data.suppliers.flatMap(supplier => {
    const context = [supplier.companyName, supplier.productionService].filter(Boolean).join("\n").slice(0, 8000);
    const shop = shopUrl(supplier.shopUrl);
    if (shop) {
      // Do not combine a brand on offer A with a product category on unrelated offer B.
      const proofs = supplier.offersPreview.length
        ? supplier.offersPreview.map(offer => `${supplier.companyName}\n${offer.title} ${offer.brief ?? ""}`)
        : [context];
      return proofs.map(proof => ({ url: shop, text: supplier.companyName, context: proof.slice(0, 8000), role: "result" as const }));
    }
    return supplier.offersPreview.flatMap(offer => {
      try {
        const u = new URL(offer.url ?? "");
        if (!/^https?:$/.test(u.protocol) || u.hostname !== "detail.1688.com" || !/^\/offer\/\d+\.html$/.test(u.pathname) || u.username || u.password || u.port) return [];
        return [{ url: `https://detail.1688.com${u.pathname}`, text: offer.title, context: `${offer.title} ${offer.brief ?? ""}`, role: "result" as const }];
      } catch { return []; }
    });
  });
}
function mapSupplierWrapper(raw: unknown): SupplierSearchSupplier | null {
  const wrapper = asRecord(raw);
  const company = asRecord(wrapper?.companyModel);
  const brand = asRecord(wrapper?.companyBrandSiteVO);
  if (!wrapper || !company) return null;

  const companyName =
    toStringOrNull(company.company) ??
    toStringOrNull(brand?.companyName) ??
    toStringOrNull(brand?.company) ??
    '';
  if (!companyName) return null;

  const enterpriseId = toStringOrNull(company.enterpriseId);
  const memberId = normalizeMemberId(
    toStringOrNull(company.userId) ?? enterpriseId ?? toStringOrNull(wrapper.memberId),
  );
  const domainUri = toStringOrNull(company.domainUri);
  const shopUrl =
    normalizeUrl(toStringOrNull(brand?.url)) ??
    normalizeDomainUrl(domainUri);
  const factoryTag =
    toStringOrNull(wrapper.factoryTag) ?? toStringOrNull(company.factoryTag);
  const factoryLevel = toStringOrNull(company.factoryLevel);
  const factoryLevelIsFactory = factoryLevel !== null && /工厂|厂/.test(factoryLevel);
  const shiliFactory = toBool(wrapper.shiliFactory);
  const superFactory = toBool(wrapper.superFactory);
  const factoryInspection = toBool(wrapper.factoryInspection);
  const isFactory =
    toBool(company.isFactory) ||
    shiliFactory ||
    superFactory ||
    factoryInspection ||
    factoryLevelIsFactory ||
    !!factoryTag;

  return {
    companyName,
    loginId: toStringOrNull(company.loginId),
    memberId,
    enterpriseId,
    realUserId: toStringOrNull(company.realUserId),
    companyId: toStringOrNull(company.id),
    shopUrl,
    factoryCardUrl: memberId
      ? `https://sale.1688.com/factory/card.html?memberId=${encodeURIComponent(memberId)}`
      : null,
    domainUri,
    location: {
      province: toStringOrNull(company.province),
      city: toStringOrNull(company.city),
      address: toStringOrNull(company.address),
      latitude: toNumber(company.latitude),
      longitude: toNumber(company.longitude),
    },
    productionService: toStringOrNull(company.productionService),
    businessMode: toStringOrNull(company.businessMode),
    tp: {
      memberLevel: toStringOrNull(company.memberLevel),
      serviceYears: toNumber(company.tpServiceYear),
      tpNum: toNumber(company.tpNum),
    },
    factory: {
      isFactory,
      factoryTag,
      factoryLevel,
      shiliFactory,
      shiliCompany: toBool(wrapper.shiliCompany),
      superFactory,
      businessInspection: toBool(wrapper.businessInspection),
      factoryInspection,
      qiJianCompany: toBool(wrapper.qiJianCompany),
      safePurchase: toBool(wrapper.safePurchase),
      trust: toBool(wrapper.trust),
    },
    service: {
      compositeScore: toNumber(company.compositeNewScore),
      wwResponseRate: toNumber(company.wwResponseRate),
      repeatRate: toNumber(company.repeatRate),
      complianceRate: toNumber(company.complianceRate),
    },
    demand: {
      payOrderCount3m: toNumber(company.payMordCnt3Month),
      payAmount3m: toNumber(company.payOrdAmt3m),
      fuzzyPayAmount3m: toStringOrNull(wrapper.fuzzyPayOrdAmt3m),
      saleQuantity3m: toNumber(company.saleQuantity3Month),
      memberBookedCount: toNumber(wrapper.memberBookedCount),
    },
    tags: uniqueStrings([
      ...splitTags(toStringOrNull(company.memberTags)),
      ...splitTags(toStringOrNull(company.productionService)),
      factoryTag,
      factoryLevel,
      toStringOrNull(company.memberLevel),
    ]),
    offersPreview: asArray(wrapper.companyOffers)
      .map(mapOfferPreview)
      .filter((o): o is SupplierOfferPreview => o !== null),
  };
}

function mapOfferPreview(raw: unknown): SupplierOfferPreview | null {
  const offer = asRecord(raw);
  if (!offer) return null;
  const title = cleanText(toStringOrNull(offer.subject) ?? '');
  if (!title) return null;
  const url = normalizeUrl(toStringOrNull(offer.detailUrl));
  const offerId =
    toStringOrNull(offer.offerId) ??
    (url ? url.match(/\/offer\/(\d+)\.html/)?.[1] ?? null : null);
  const priceValue = toNumber(offer.price);
  return {
    offerId,
    title,
    url,
    price: {
      text: priceValue !== null ? `¥${priceValue}` : toStringOrNull(offer.price),
      value: priceValue,
    },
    unit: toStringOrNull(offer.unit),
    image: normalizeUrl(toStringOrNull(offer.picUrl)),
    bookedCount: toNumber(offer.bookedCount),
    saleQuantity: toNumber(offer.saleQuantity),
    quantitySumMonth: toNumber(offer.quantitySumMonth),
    brief: cleanText(toStringOrNull(offer.brief) ?? '') || null,
  };
}

function parseJsonLike(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = trimmed.match(/^[\w$.]+\((.*)\);?$/s);
    if (!match?.[1]) throw new Error('Company search response is not JSON.');
    return JSON.parse(match[1]);
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function toStringOrNull(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = cleanText(value);
    return trimmed || null;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/,/g, '').trim();
  if (!cleaned || cleaned === '-1') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function toBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return ['true', '1', 'y', 'yes', '是'].includes(normalized);
  }
  return false;
}

function cleanText(value: string): string {
  return Buffer.from(value.replaceAll("\0", ""), "utf8").toString("utf8").replace(/<\/?font[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

function normalizeMemberId(value: string | null): string | null {
  if (!value) return null;
  if (value.startsWith('a-b2b-')) return value.slice(2);
  if (value.startsWith('b2b-')) return value;
  return null;
}

function normalizeDomainUrl(value: string | null): string | null {
  if (!value) return null;
  return normalizeUrl(value.includes('://') || value.startsWith('//') ? value : `https://${value}`);
}

function normalizeUrl(value: string | null): string | null {
  if (!value) return null;
  if (value.startsWith('//')) return `https:${value}`;
  if (/^https?:\/\//i.test(value)) return value;
  return null;
}

function splitTags(value: string | null): string[] {
  if (!value) return [];
  return value
    .split(/[;；,，|]/)
    .map((s) => s.trim())
    .filter((s) => !!s && !/^\d+$/.test(s));
}

function uniqueStrings(values: Array<string | null>): string[] {
  return [...new Set(values.filter((v): v is string => !!v))];
}

