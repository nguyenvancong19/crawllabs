/** Shared enums, problem details and model helpers (SAD 08 §8.1–8.2). */
import { z } from "zod";

/** Ids of components that describe request bodies (JSON Schema `io: "input"`: defaults are optional). */
export const INPUT_COMPONENTS = new Set<string>();

/** Register a response/shared component under a stable OpenAPI name. */
export function model<T extends z.ZodType>(id: string, schema: T, description?: string): T {
  return schema.meta(description ? { id, description } : { id });
}

/** Register a request-body component built from a (refined) strict object. */
export function inputModel<T extends z.ZodType>(id: string, schema: T, description?: string): T {
  INPUT_COMPONENTS.add(id);
  return model(id, schema, description);
}

/** Register a request-body component: unknown fields are rejected (HTTP 422). */
export function input<T extends z.ZodRawShape>(id: string, shape: T, description?: string) {
  return inputModel(id, z.strictObject(shape), description);
}

export const datetime = () => z.iso.datetime({ offset: true });
export const nullableDatetime = () => datetime().nullable();

export const Role = z.enum(["admin", "operator", "viewer"]);
export const MinRole = z.enum(["public", ...Role.options]);
export const RunStatus = z.enum([
  "draft", "queued", "running", "partial", "completed", "completed_with_pending", "failed", "cancelled",
]);
export const RunMode = z.enum(["realtime", "batch"]);
export const QueryStatus = z.enum(["pending", "scheduled", "running", "ok", "error", "blocked", "waiting_human", "skipped"]);
export const ReasonCode = z.enum([
  "HTTP_4XX", "HTTP_5XX", "TIMEOUT", "DNS", "TLS", "RATE_LIMITED", "CAPTCHA", "LOGIN_REQUIRED", "ROBOTS_DISALLOW",
  "BUDGET_EXCEEDED", "CIRCUIT_OPEN", "PROVIDER_ERROR", "CANCELLED", "HUMAN_TIMEOUT", "AMBIGUOUS_SUBMIT", "BLOCKED_DESTINATION", "CONTENT_MISMATCH", "URL_QUOTA_REACHED",
  "COMPANY_PAYLOAD_INVALID", "COMPANY_PAYLOAD_TIMEOUT", "COMPANY_ADAPTER_UNAVAILABLE", "COMPANY_SEARCH_PARTIAL",
]);
export const SupplierType = z.enum(["wholesaler", "distributor", "trading", "supply_chain", "oem", "retail", "brand_owner", "unrelated"]);
export const VerificationStatus = z.enum(["verified", "cross_checked", "unverified", "conflict"]);
export const VerifiedField = z.enum(["legal_name", "phone", "address", "uscc"]);
export const RiskLevel = z.enum(["critical", "warning", "check", "note"]);
export const PriorityGroup = z.enum(["A", "B", "C", "D"]);
export const FollowUp = z.enum(["need_contact", "need_check", "ready"]);
export const ContactOwner = z.enum(["company", "organizer", "platform", "shared", "listing"]);
export const SourceType = z.enum([
  "serp_baidu", "serp_bing", "website", "directory", "1688", "amap", "registry", "manual_social",
]);
export const SnapshotTrigger = z.enum(["incremental", "recompute", "finalize"]);
export const ExportFormat = z.enum(["xlsx", "csv"]);
export const ExportStatus = z.enum(["pending", "ready", "failed"]);
export const LinkMode = z.enum(["ui", "signed"]);
export const HumanTaskKind = z.enum(["login_1688", "captcha", "registry_lookup"]);
export const HumanTaskStatus = z.enum(["open", "claimed", "done", "expired", "cancelled"]);
export const LeadPlatform = z.enum(["red", "douyin", "wechat", "other"]);
export const RegistrySite = z.enum(["qichacha", "tianyancha", "gsxt", "other"]);
export const ConfigKind = z.enum(["keywords", "sources", "llm", "classify", "risk", "scoring", "export", "budget", "notify"]);
export const ProfileStatus = z.enum(["draft", "needs_login", "ready", "busy", "cooling_down", "disabled", "error"]);
export const ProxyStatus = z.enum(["untested", "ok", "error"]);
export const HostStatus = z.enum(["online", "degraded", "offline"]);
export const CircuitState = z.enum(["closed", "open", "half_open"]);

export const ProblemFieldError = model(
  "ProblemFieldError",
  z.object({
    path: z.string().describe("Đường dẫn trường lỗi, ví dụ `body.brand_keys.0`"),
    message: z.string(),
  }),
);

/** Loose: RFC 9457 extension members (e.g. `claimed_by_name`, `action`) may follow the standard ones. */
export const Problem = model(
  "Problem",
  z.looseObject({
    type: z.string().default("about:blank"),
    title: z.string(),
    status: z.int(),
    detail: z.string().optional(),
    instance: z.string().optional(),
    code: z.string().optional().describe("Mã máy đọc được, ví dụ `ALREADY_CLAIMED`"),
    errors: z.array(ProblemFieldError).optional(),
  }),
  "RFC 9457 problem details.",
);

export function page<T extends z.ZodType>(id: string, item: T) {
  return model(id, z.object({ items: z.array(item), next_cursor: z.string().nullable(), total: z.int() }));
}

export const Accepted = model("Accepted", z.object({ accepted: z.boolean().default(true) }));

export type Problem = z.infer<typeof Problem>;
export type ProblemFieldError = z.infer<typeof ProblemFieldError>;
export type Role = z.infer<typeof Role>;
export type MinRole = z.infer<typeof MinRole>;
