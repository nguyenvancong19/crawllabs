import { z } from "zod";

import {
  ConfigKind,
  datetime,
  input,
  model,
  nullableDatetime,
  page,
  QueryStatus,
  ReasonCode,
  RunMode,
  RunStatus,
  SnapshotTrigger,
} from "./common.ts";

const configOverrides = () => z.partialRecord(ConfigKind, z.int()).default({}).describe("kind → config_version.id");

export const Alibaba1688Api = z.strictObject({
  provider: z.literal("nexscope"),
  page_size: z.int().min(10).max(100).default(20),
  max_pages_per_query: z.int().min(1).max(20).default(1),
  max_queries: z.int().min(1).max(100).default(3),
  max_shops_per_query: z.int().min(1).max(1000).default(30),
  max_shops: z.int().min(1).max(1000).default(100),
  // Backward compatibility only; not enforced.
  max_requests: z.int().min(1).max(100).optional(),
  max_credits: z.number().min(25).max(2500).optional(),
  enrich: z.boolean().default(true),
});

const SerpLimits = z.object({
  max_raw_urls: z.int().min(10).max(50000).default(1400),
  depth_per_query: z.int().min(10).max(700).default(100),
  depth_by_source: z.object({ baidu: z.int().min(10).max(700), bing_cn: z.int().min(10).max(700) }).optional(),
  allocation: z.enum(["per_query", "balanced"]).optional(),
  quota_basis: z.enum(["raw", "unique"]).optional(),
});
export const SourcingInput = z.strictObject({
  product_type: z.string().trim().min(2).max(100),
  product_terms: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
  description: z.string().trim().max(4000).default(""),
});

export const RunCreate = input("RunCreate", {
  brand_keys: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  city_key: z.string().min(1),
  supplier_types: z.array(z.string()).min(1),
  max_queries_per_source: z.int().min(1).max(500).default(100),
  unlimited_serp_queries: z.boolean().default(true),
  sourcing: SourcingInput.optional(),
  criteria: z.record(z.string(), z.unknown()).default({}),
  serp_limits: SerpLimits.optional(),
  query_packs: z.array(z.string().min(1).max(60)).max(30).optional()
    .describe("Gói truy vấn có sẵn (keywords.query_packs) cho lần chạy này; bỏ trống = các gói mặc định của thành phố"),
  reuse_days: z.int().min(0).max(90).optional()
    .describe("Dùng lại kết quả tìm kiếm giống hệt từ các lần chạy trong N ngày (không trả phí lại); 0 = luôn tìm mới; bỏ trống = theo cấu hình nguồn"),
  alibaba1688_api: Alibaba1688Api.optional(),
  extra_keywords: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  mode: RunMode.default("realtime"),
  sources: z.array(z.string()).nullable().optional().describe("Bỏ trống = mọi nguồn đang bật"),
  config_overrides: configOverrides(),
});

export const KeywordPreviewRequest = input("KeywordPreviewRequest", {
  sourcing: SourcingInput.optional(),
  generate_variants: z.boolean().default(false),
  brand_keys: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
  city_key: z.string().min(1),
  supplier_types: z.array(z.string()).min(1),
  max_queries_per_source: z.int().min(1).max(500).default(100),
  unlimited_serp_queries: z.boolean().default(true),
  extra_keywords: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
  sources: z.array(z.string()).nullable().optional().describe("Bỏ trống = mọi nguồn đang bật"),
  query_packs: z.array(z.string().min(1).max(60)).max(30).optional()
    .describe("Gói truy vấn có sẵn (keywords.query_packs) cho lần chạy này; bỏ trống = các gói mặc định của thành phố"),
});

export const PlannedQueryOut = model(
  "PlannedQueryOut",
  z.object({ source: z.string(), text: z.string(), origin: z.enum(["template", "extra", "llm", "pack"]) }),
);

export const KeywordPreview = model(
  "KeywordPreview",
  z.object({
    area_label: z.string().describe("Khu vực tìm kiếm đã hiểu từ city_key"),
    queries: z.array(PlannedQueryOut),
    max_queries_per_source: z.int(),
    unlimited_serp_queries: z.boolean().optional(),
    llm_variants: z
      .object({ enabled: z.boolean(), max: z.int(), note: z.string().optional() })
      .describe("Biến thể AI (nếu bật) được sinh khi run bắt đầu và thêm vào bộ chốt, tối đa `max` mỗi nguồn"),
  }),
);

export const QualityGateOut = model(
  "QualityGateOut",
  z.object({
    snapshot_seq: z.int(),
    verdict: z.enum(["pass", "warn", "block"]).describe("block: không gửi khách; warn: cần xem lại"),
    longlist: z.int(),
    relevant: z.int(),
    relevant_share: z.number(),
    shortlist_in_area: z.int(),
    junk: z.array(z.object({ name: z.string(), reason: z.string() })),
    reasons: z.array(z.string()),
  }),
);

export const QueryCounts = model(
  "QueryCounts",
  z.object({
    total: z.int().default(0),
    ok: z.int().default(0),
    error: z.int().default(0),
    blocked: z.int().default(0),
    waiting: z.int().default(0),
    pending: z.int().default(0),
    running: z.int().optional(),
    skipped: z.int().optional(),
    partial: z.number().nonnegative().optional().describe("Phần truy vấn 1688 đang dở đã xử lý, quy đổi theo danh sách URL hiện có; không gồm truy vấn đã kết thúc"),
  }),
);

export const RunProgress = model(
  "RunProgress",
  z.object({
    queries: QueryCounts,
    pipeline: z.object({
      total_urls: z.int(), pending_urls: z.int(), fetched_urls: z.int(), blocked_urls: z.int(), error_urls: z.int(), skipped_urls: z.int(), extract_pending: z.int(), human_pending: z.int(),
    }).optional(),
    suppliers: z.int().default(0),
    shortlist: z.int().default(0),
    snapshot_seq: z.int().nullable().default(null),
    apify_cost: z.object({known_usd:z.number(),pending_runs:z.int(),unavailable_runs:z.int(),reused_runs:z.int()}).optional(),
    cost_usd: z.number().default(0),
    reused_queries: z.int().optional().describe("Truy vấn trả lời bằng kết quả đã tìm ở lần chạy trước (không trả phí)"),
    saved_usd: z.number().optional().describe("Ước tính chi phí tìm kiếm đã tránh được nhờ dùng lại"),
    serp: z.object({ raw_urls: z.int(), max_raw_urls: z.int(), kept_urls: z.int(), duplicate_urls: z.int(), excluded_urls: z.int(), received_urls: z.int(), exclusion_reasons: z.record(z.string(), z.int()).optional(), quota_basis: z.enum(["raw", "unique"]).optional(), overflow_urls: z.int().optional() }).optional(),
    alibaba1688: z.object({
      nexscope: z.object({ requests: z.int(), reserved_credits: z.number(), pages: z.int(), products: z.int(), duplicates: z.int(), excluded: z.int(), unresolved: z.int(), uncertain: z.int(), overflow: z.int(), credits: z.number(), unknown_credit_calls: z.int() }).optional(),
      total_urls: z.int(), processed_urls: z.int(), fetched_urls: z.int(), skipped_urls: z.int(), error_urls: z.int(), shops: z.int(),
    }).optional(),
  }),
);

export const ExcelBatchInfo = model("ExcelBatchInfo", z.object({
  id: z.uuid(), name: z.string(), row_number: z.int(), product: z.string(), max_concurrent: z.int().min(1).max(3),
}));
const runListItemShape = {
  excel_batch: ExcelBatchInfo.optional(),
  id: z.int(),
  label: z.string(),
  status: RunStatus,
  has_open_human_task: z.boolean(),
  archived_at: nullableDatetime(),
  brand_keys: z.array(z.string()),
  city_key: z.string(),
  supplier_types: z.array(z.string()),
  mode: RunMode,
  created_at: datetime(),
  started_at: nullableDatetime(),
  finished_at: nullableDatetime(),
  progress: RunProgress,
};

export const RunListItem = model("RunListItem", z.object(runListItemShape));
export const RunListPage = page("RunListPage", RunListItem);

export const RunDetail = model(
  "RunDetail",
  z.object({
    ...runListItemShape,
    config_versions: z.partialRecord(ConfigKind, z.int()),
    sources: z.array(z.string()),
    criteria: z.record(z.string(), z.unknown()),
    extra_keywords: z.array(z.string()),
    failure_reason: z.string().nullable(),
    reference_list_id: z.int().nullable(),
  }),
);

export const RecomputeRequest = input("RecomputeRequest", { config_overrides: configOverrides() });

export const RecomputeAccepted = model("RecomputeAccepted", z.object({ recompute_request_id: z.uuid() }));

export const QueryAttempt = model(
  "QueryAttempt",
  z.object({
    attempt_no: z.int(),
    status: z.string(),
    reason_code: ReasonCode.nullable(),
    reason_detail: z.string().nullable(),
    result_count: z.int().nullable(),
    egress: z.string().nullable(),
    started_at: datetime(),
    finished_at: datetime(),
  }),
);

export const SkippedUrl = model("SkippedUrl", z.object({
  stage: z.literal("human_required").optional(),
  url: z.string(),
  final_url: z.string().nullable(),
  reason_code: z.string(),
  reason_detail: z.string(),
  http_status: z.int().nullable(),
  skipped_at: datetime(),
  profile_id: z.int().nullable(),
}));

export const QueryLogItem = model(
  "QueryLogItem",
  z.object({
    id: z.int(),
    source: z.string(),
    query_text: z.string(),
    origin: z.string(),
    status: QueryStatus,
    reason_code: ReasonCode.nullable(),
    reason_detail: z.string().nullable(),
    attempts: z.int(),
    result_count: z.int().nullable(),
    egress: z.string().nullable(),
    last_ran_at: nullableDatetime(),
    next_attempt_at: nullableDatetime(),
    apify: z.object({version:z.literal(5),actor_run_id:z.string(),dataset_id:z.string(),received:z.int().nonnegative(),kept:z.int().nonnegative(),excluded:z.int().nonnegative(),invalid:z.int().nonnegative(),results:z.array(z.object({row:z.int().positive(),status:z.enum(["kept","excluded","invalid"]),code:z.string(),reason:z.string(),product_url:z.string().nullable(),shop_url:z.string().nullable(),title:z.string().nullable(),supplier_name:z.string().nullable()})).max(500)}).optional(),
    skipped_urls: z.array(SkippedUrl).optional().describe("URL không xử lý được và đã được bỏ qua"),
    work: z.object({ current_url: z.string().nullable(), parent_url: z.string().nullable(), matched_text: z.string().nullable(), page_visits: z.int(), wait_count: z.int() }).optional(),
    attempt_log: z.array(QueryAttempt).nullable().optional().describe("Chỉ có khi `?expand=attempts`"),
  }),
);
export const QueryLogPage = page("QueryLogPage", QueryLogItem);

export const SnapshotCounts = model(
  "SnapshotCounts",
  z.object({ suppliers: z.int(), shortlist: z.int(), new: z.int(), critical: z.int() }),
);

export const SnapshotItem = model(
  "SnapshotItem",
  z.object({
    seq: z.int(),
    trigger: SnapshotTrigger,
    request_id: z.uuid().nullable(),
    is_final: z.boolean(),
    created_at: datetime(),
    counts: SnapshotCounts,
  }),
);
