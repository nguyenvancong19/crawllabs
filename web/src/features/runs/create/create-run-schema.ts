import { z } from "zod";

import type { Meta, RunCreate } from "@/api/types";

/** Results per SERP query by default; every 10 results is billed, so 700 costs 7× more. */
export const DEFAULT_SERP_DEPTH = 100;

export const MAX_EXTRA_KEYWORDS = 30;

/** Days a search identical to one of an earlier run is answered from it instead of paying again (0: always search). */
export const REUSE_OPTIONS = [
  { value: 0, label: "Luôn tìm mới (trả phí mọi truy vấn)" },
  { value: 3, label: "Dùng lại kết quả trong 3 ngày" },
  { value: 7, label: "Dùng lại kết quả trong 7 ngày" },
  { value: 14, label: "Dùng lại kết quả trong 14 ngày" },
  { value: 30, label: "Dùng lại kết quả trong 30 ngày" },
] as const;
export const DEFAULT_REUSE_DAYS = 14;
export const MAX_KEYWORD_LENGTH = 100;

/** One keyword per line; trims, drops blanks and duplicates (case-insensitive), keeps order. */
export function parseKeywords(text: string): string[] {
  const seen = new Set<string>();
  return text
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter((line) => {
      const key = line.toLowerCase();
      if (!line || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export const createRunSchema = z.object({
  apify_browser_enrich: z.boolean().optional(),
  apify_max_browser_shops: z.number().int().min(0).max(100).optional(),
  apify_max_results: z.number().int().min(1).max(500).optional(),
  apify_max_queries: z.number().int().min(1).max(20).optional(),
  apify_product_urls: z.string().optional(),
  alibaba1688_api: z.object({
    provider: z.literal("nexscope"),
    page_size: z.number().int().min(10).max(100),
    max_pages_per_query: z.number().int().min(1).max(20),
    max_queries: z.number().int().min(1).max(100),
    max_shops_per_query: z.number().int().min(1).max(1000),
    max_shops: z.number().int().min(1).max(1000),
    enrich: z.boolean(),
  }).optional(),
  product_type: z.string().trim().min(2, "Nhập loại sản phẩm.").max(100),
  product_terms: z.string().max(2000),
  description: z.string().max(4000),
  brand_keys: z.array(z.string()),
  brand_names: z.string(),
  city_key: z.string().min(1, "Chọn khu vực tìm kiếm."),
  supplier_types: z.array(z.string()).min(1, "Chọn ít nhất một loại hình."),
  sources: z.array(z.string()).min(1, "Chọn ít nhất một nguồn."),
  extra_keywords: z.string().superRefine((text, ctx) => {
    const keywords = parseKeywords(text);
    if (keywords.length > MAX_EXTRA_KEYWORDS) {
      ctx.addIssue({ code: "custom", message: `Tối đa ${MAX_EXTRA_KEYWORDS} từ khóa (đang có ${keywords.length}).` });
    }
    const tooLong = keywords.find((k) => k.length > MAX_KEYWORD_LENGTH);
    if (tooLong) ctx.addIssue({ code: "custom", message: `Mỗi từ khóa tối đa ${MAX_KEYWORD_LENGTH} ký tự: “${tooLong.slice(0, 24)}…”.` });
  }),
  serp_max_raw_urls: z.number().int().min(10, "Tối thiểu 10 URL.").max(50000, "Tối đa 50.000 URL mỗi lần chạy.").optional(),
  max_queries_per_source: z.number().int().min(1, "Tối thiểu 1 truy vấn.").max(500, "Tối đa 500 truy vấn mỗi nguồn.").optional(),
  serp_depth: z.number().int().min(10).max(700).optional(),
  baidu_depth: z.number().int().min(10).max(700).optional(),
  bing_depth: z.number().int().min(10).max(700).optional(),
  unlimited_serp_queries: z.boolean().optional(),
  serp_allocation: z.enum(["per_query", "balanced"]).optional(),
  reuse_days: z.number().int().min(0).max(90),
  query_packs: z.array(z.string()),
  mode: z.enum(["realtime", "batch"]),
}).superRefine((value, ctx) => {
  if (value.sources.includes("apify_1688_wholesale")) {
    const urls = parseKeywords(value.apify_product_urls ?? "");
    if (!urls.length || urls.length > 100 || urls.some(u => !/^https:\/\/detail\.1688\.com\/offer\/\d+\.html(?:\?[^#]*)?$/.test(u))) ctx.addIssue({code:"custom", path:["apify_product_urls"], message:"Nhập 1–100 URL sản phẩm https://detail.1688.com/offer/ID.html."});
  }
  const terms = parseKeywords(value.product_terms);
  if (terms.length > 20 || terms.some(t => t.length > 100)) ctx.addIssue({code:"custom",path:["product_terms"],message:"Tối đa 20 tên tìm kiếm, mỗi tên tối đa 100 ký tự."});
});

export type CreateRunValues = z.infer<typeof createRunSchema>;

type QueryPackMeta = Meta["query_packs"][number];

/** A pack for some cities also serves a district inside them (440106 is in Guangzhou, 4401). */
export function packFitsCity(pack: QueryPackMeta, cityKey: string): boolean {
  return pack.cities.length === 0 || pack.cities.includes(cityKey) || pack.region_codes.some((code) => /^\d+$/.test(cityKey) && cityKey.startsWith(code));
}

/** The chosen packs that apply to the city, in the meta's order. */
export function packsForCity(meta: Meta | undefined, cityKey: string, chosen: readonly string[]): string[] {
  return (meta?.query_packs ?? []).filter((p) => chosen.includes(p.key) && packFitsCity(p, cityKey)).map((p) => p.key);
}

/** Sources pre-selected for a new run: every enabled source that needs no logged-in account (SERP). */
export function defaultSources(meta: Meta | undefined): string[] {
  return (meta?.sources ?? []).filter((s) => s.enabled && !s.requires_account).map((s) => s.key);
}

export function defaultValues(meta: Meta | undefined): CreateRunValues {
  return {
    apify_browser_enrich: true, apify_max_browser_shops: 20,
    apify_max_results: 40, apify_max_queries: 3, apify_product_urls: "",
    product_type: "", product_terms: "", description: "",
    brand_keys: [],
    brand_names: "",
    city_key: meta?.cities.length === 1 ? meta.cities[0]!.key : "",
    supplier_types: [],
    sources: defaultSources(meta),
    extra_keywords: "",
    serp_max_raw_urls: 1400,
    serp_allocation: "balanced",
    serp_depth: DEFAULT_SERP_DEPTH,
    baidu_depth: DEFAULT_SERP_DEPTH,
    bing_depth: DEFAULT_SERP_DEPTH,
    unlimited_serp_queries: false,
    max_queries_per_source: 20,
    reuse_days: DEFAULT_REUSE_DAYS,
    query_packs: [],
    mode: "realtime",
  };
}

/** Form values → API body. Unknown/disabled sources are dropped defensively. */
export function toRunCreate(values: CreateRunValues, meta: Meta | undefined): RunCreate {
  const enabled = new Set((meta?.sources ?? []).filter((s) => s.enabled).map((s) => s.key));
  return {
    brand_keys: [],
    sourcing: {product_type: values.product_type, product_terms: parseKeywords(values.product_terms), description: values.description},
    city_key: values.city_key,
    supplier_types: values.supplier_types,
    sources: values.sources.filter((key) => enabled.has(key)),
    extra_keywords: parseKeywords(values.extra_keywords),
    mode: values.mode,
    max_queries_per_source: values.max_queries_per_source ?? 100,
    unlimited_serp_queries: values.unlimited_serp_queries ?? true,
    reuse_days: values.reuse_days,
    query_packs: [],
    serp_limits: { max_raw_urls: values.serp_max_raw_urls ?? 1400, depth_per_query: values.serp_depth ?? DEFAULT_SERP_DEPTH, depth_by_source: { baidu: values.baidu_depth ?? DEFAULT_SERP_DEPTH, bing_cn: values.bing_depth ?? DEFAULT_SERP_DEPTH }, allocation: values.serp_allocation ?? "balanced", quota_basis: "unique" },
    ...(values.sources.includes("alibaba1688") && values.alibaba1688_api ? { alibaba1688_api: values.alibaba1688_api } : {}),
    criteria: values.sources.some(s => s.startsWith("apify_")) ? { apify: { browser_enrich:values.apify_browser_enrich ?? true, max_browser_shops:values.apify_max_browser_shops ?? 20, max_results: values.apify_max_results ?? 40, max_queries: values.apify_max_queries ?? 3, product_urls: values.sources.includes("apify_1688_wholesale") ? parseKeywords(values.apify_product_urls ?? "") : [] } } : {},
    config_overrides: {},
  };
}
