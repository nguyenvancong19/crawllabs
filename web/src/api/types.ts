import type { components, paths } from "./schema";

type Schemas = components["schemas"];

export type UserOut = Schemas["UserOut"];
export type UserCreate = Schemas["UserCreate"];
export type UserPatch = Schemas["UserPatch"];
export type TokenResponse = Schemas["TokenResponse"];
export type Role = UserOut["role"];
export type Meta = Schemas["Meta"];
export type SourceMeta = Schemas["SourceMeta"];
export type RunListItem = Schemas["RunListItem"];
export type RunListPage = Schemas["RunListPage"];
export type RunDetail = Schemas["RunDetail"];
export type RunCreate = Schemas["RunCreate"];
export type KeywordPreviewRequest = Schemas["KeywordPreviewRequest"];
export type KeywordPreview = Schemas["KeywordPreview"];
export type PlannedQuery = Schemas["PlannedQueryOut"];
export type RegionItem = Schemas["RegionItem"];
export type RunProgress = Schemas["RunProgress"];
export type QueryCounts = Schemas["QueryCounts"];
export type RunStatus = RunListItem["status"];
export type HumanTaskItem = Schemas["HumanTaskItem"];
export type HumanTaskStatus = HumanTaskItem["status"];
export type HumanTaskKind = HumanTaskItem["kind"];
export type VncClaim = Schemas["VncClaim"];
export type RegistryClaim = Schemas["RegistryClaim"];
export type Problem = Schemas["Problem"];

export type QueryLogItem = Schemas["QueryLogItem"];
export type QueryLogPage = Schemas["QueryLogPage"];
export type QueryAttempt = Schemas["QueryAttempt"];
export type QueryStatus = QueryLogItem["status"];
export type SnapshotItem = Schemas["SnapshotItem"];
export type SupplierListItem = Schemas["SupplierListItem"];
export type SupplierListPage = Schemas["SupplierListPage"];
export type SupplierDetail = Schemas["SupplierDetail"];
export type SupplierHistoryItem = Schemas["SupplierHistoryItem"];
export type SupplierType = SupplierListItem["supplier_type"];
export type RegionStatus = SupplierListItem["region_status"];
export type VerificationStatus = SupplierDetail["verification"][string];
export type RiskFlag = Schemas["RiskFlagOut"];
export type FlagLevel = RiskFlag["level"];
export type ClaimOut = Schemas["ClaimOut"];
export type ScoreCriterion = Schemas["ScoreCriterion"];
export type ContactPointOut = Schemas["ContactPointOut"];
export type EvidenceMeta = Schemas["EvidenceMeta"];
export type ContentUrl = Schemas["ContentUrl"];
export type ExportListItem = Schemas["ExportListItem"];
export type ExportCreate = Schemas["ExportCreate"];

export type ConfigKind = Schemas["ConfigVersionOut"]["kind"];
export type ConfigVersionOut = Schemas["ConfigVersionOut"];
export type ConfigVersionBody = Schemas["ConfigVersionBody"];
export type ConfigCreated = Schemas["ConfigCreated"];
export type ValidateResult = Schemas["ValidateResult"];
export type JsonPatchOp = Schemas["JsonPatchOp"];

export type LlmProviderOut = Schemas["LlmProviderOut"];
export type LlmTestResult = Schemas["LlmTestResult"];
export type SourceCredentialOut = Schemas["SourceCredentialOut"];
export type SourceHealthOut = Schemas["SourceHealthOut"];
export type UsageResponse = Schemas["UsageResponse"];
export type UsageRow = Schemas["UsageRow"];
export type BudgetStatus = Schemas["BudgetStatus"];

export type BrowserProfileListItem = Schemas["BrowserProfileListItem"];
export type BrowserProfileDetail = Schemas["BrowserProfileDetail"];
export type BrowserProfileCreate = Schemas["BrowserProfileCreate"];
export type BrowserProfilePatch = Schemas["BrowserProfilePatch"];
export type ProfileStatus = BrowserProfileListItem["status"];
export type ProfileLimits = Schemas["ProfileLimits"];
export type ActiveHours = Schemas["ActiveHours"];
export type SessionCheckEntry = Schemas["SessionCheckEntry"];
export type CookieSummary = Schemas["CookieSummary"];
export type ConcurrencySlot = Schemas["ConcurrencySlot"];
export type SlotState = ConcurrencySlot["slot_state"];
export type BrowserHostOut = Schemas["BrowserHostOut"];
export type HostStatus = BrowserHostOut["status"];
/** Path enum of POST /browser-profiles/{id}/{action}. */
export type ProfileAction = paths["/api/v1/browser-profiles/{profile_id}/{action}"]["post"]["parameters"]["path"]["action"];

export type EventTicket = Schemas["EventTicket"];
export type SseEventData = Schemas["SseEventData"];
export type SseEventType = SseEventData["type"];


/** Sources whose credentials the API accepts (path enum of PUT /sources/{source}/credentials). */
export type CredentialSource = paths["/api/v1/sources/{source}/credentials"]["put"]["parameters"]["path"]["source"];
