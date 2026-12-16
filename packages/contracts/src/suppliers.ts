import { z } from "zod";

import {
  ContactOwner,
  datetime,
  FollowUp,
  model,
  page,
  PriorityGroup,
  RegistrySite,
  RiskLevel,
  SourceType,
  SupplierType,
  VerificationStatus,
  VerifiedField,
} from "./common.ts";

export const RiskSummary = model(
  "RiskSummary",
  z.object({ critical: z.int().default(0), warning: z.int().default(0), check: z.int().default(0), note: z.int().default(0) }),
);

const supplierListShape = {
  supplier_id: z.int(),
  supplier_key: z.string(),
  shortlist_rank: z.int().nullable(),
  in_shortlist: z.boolean(),
  name: z.string().nullable(),
  legal_name: z.string().nullable(),
  uscc: z.string().nullable(),
  is_new: z.boolean(),
  supplier_type: SupplierType,
  type_reason: z.string(),
  score_total: z.number(),
  dedup_conflict: z.boolean(),
  region_status: z.enum(["match", "outside", "unknown"]).describe("So với khu vực của run: trong, ngoài, chưa rõ"),
  risk_summary: RiskSummary,
  verification: z.partialRecord(VerifiedField, VerificationStatus),
  phones: z.array(z.string()),
  wechat_ids: z.array(z.string()),
  address: z.string().nullable(),
  website: z.string().nullable(),
  brands: z.array(z.string()),
  brand_status: z.enum(["confirmed", "unverified"]).optional(),
  source_count: z.int(),
  thumb_evidence_id: z.int().nullable(),
  priority_group: PriorityGroup.nullable().describe("Nhóm ưu tiên (chấm điểm đầu mối); null: chưa đủ dấu hiệu hoặc snapshot chấm điểm kiểu cũ"),
  follow_up: FollowUp.nullable(),
  contact_total: z.number().min(0).max(100).nullable().describe("Độ đầy đủ liên hệ 0–100; null với snapshot chấm điểm kiểu cũ"),
  business_tags: z.array(z.string()),
};

export const SupplierListItem = model("SupplierListItem", z.object(supplierListShape));
export const SupplierListPage = page("SupplierListPage", SupplierListItem);

export const VerificationDetail = model(
  "VerificationDetail",
  z.object({
    status: VerificationStatus,
    value: z.string().nullable(),
    source_groups: z.array(z.string()),
    claim_ids: z.array(z.int()),
  }),
);

export const RiskFlagOut = model(
  "RiskFlagOut",
  z.object({
    rule_id: z.string(),
    level: RiskLevel,
    message: z.string(),
    claim_id: z.int().nullable(),
    evidence_id: z.int().nullable(),
    url: z.string().nullable(),
    quote: z.string().nullable(),
    computed: z.record(z.string(), z.unknown()).nullable(),
  }),
);

export const ScoreCriterion = model(
  "ScoreCriterion",
  z.object({
    weight: z.number(),
    s: z.number().min(0).max(1),
    points: z.number(),
    reason: z.string(),
    claim_ids: z.array(z.int()),
  }),
);

export const ScorePenalty = model(
  "ScorePenalty",
  z.object({ warning_count: z.int(), per_warning: z.number(), points: z.number() }),
);

export const ScoreOut = model(
  "ScoreOut",
  z.object({
    total: z.number().min(0).max(100),
    breakdown: z.record(z.string(), ScoreCriterion),
    penalty: ScorePenalty,
  }),
);

export const ContactPointOut = model(
  "ContactPointOut",
  z.object({
    kind: z.enum(["phone", "wechat", "email", "contact_person", "website", "shop", "douyin", "xiaohongshu", "address"]),
    value: z.string(),
    owner: ContactOwner,
    provenance: z.enum(["verified", "self_declared"]),
    confidence: z.enum(["high", "medium", "low"]),
    claim_ids: z.array(z.int()),
    sources: z.array(z.object({ url: z.string().nullable(), group: z.string(), quote: z.string(), collected_at: datetime() })),
  }),
);

export const ClaimOut = model(
  "ClaimOut",
  z.object({
    id: z.int(),
    field: z.string(),
    raw_value: z.string(),
    norm_value: z.string().nullable(),
    quote: z.string(),
    source_type: SourceType,
    source_group: z.string(),
    evidence_id: z.int(),
    url: z.string().nullable(),
    collected_at: datetime(),
  }),
);

export const RegistryEntryOut = model(
  "RegistryEntryOut",
  z.object({
    id: z.int(),
    found: z.boolean(),
    uscc: z.string().nullable(),
    legal_name: z.string().nullable(),
    reg_status: z.string().nullable(),
    founded_date: z.iso.date().nullable(),
    business_scope: z.string().nullable(),
    registered_address: z.string().nullable(),
    source_site: RegistrySite,
    attachment_upload_id: z.int().nullable(),
    entered_at: datetime(),
  }),
);

export const SupplierDetail = model(
  "SupplierDetail",
  z.object({
    ...supplierListShape,
    canonical: z.record(z.string(), z.unknown()),
    verification_detail: z.partialRecord(VerifiedField, VerificationDetail),
    risk_flags: z.array(RiskFlagOut),
    score: ScoreOut,
    contact_breakdown: z.record(z.string(), ScoreCriterion).nullable(),
    contacts: z.array(ContactPointOut).nullable(),
    claims: z.array(ClaimOut),
    registry_entry: RegistryEntryOut.nullable(),
    open_registry_task_id: z.int().nullable(),
  }),
);

export const SupplierHistoryItem = model(
  "SupplierHistoryItem",
  z.object({
    run_id: z.int(),
    run_label: z.string(),
    snapshot_seq: z.int(),
    score_total: z.number(),
    in_shortlist: z.boolean(),
    supplier_type: SupplierType,
    created_at: datetime(),
  }),
);

export const EvidenceKind = z.enum(["shot", "thumb", "html", "text", "json"]);

export const EvidenceMeta = model(
  "EvidenceMeta",
  z.object({
    id: z.int(),
    source_type: SourceType,
    url: z.string().nullable(),
    final_url: z.string().nullable(),
    fetched_at: datetime(),
    http_status: z.int().nullable(),
    render_mode: z.enum(["http", "browser", "cdp", "api", "manual"]),
    has_shot: z.boolean(),
    upload_status: z.enum(["pending", "uploaded", "failed"]),
  }),
);

export const ContentUrl = model("ContentUrl", z.object({ url: z.string(), expires_at: datetime() }));
