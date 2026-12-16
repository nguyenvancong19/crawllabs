/** Exports, human tasks and manual inputs. */
import { z } from "zod";

import {
  datetime,
  ExportFormat,
  ExportStatus,
  HumanTaskKind,
  HumanTaskStatus,
  input,
  inputModel,
  LeadPlatform,
  LinkMode,
  model,
  nullableDatetime,
  page,
  RegistrySite,
} from "./common.ts";

export const ExportCreate = input("ExportCreate", {
  format: ExportFormat.default("xlsx"),
  snapshot: z.int().nullable().optional().describe("seq; bỏ trống = snapshot mới nhất"),
  export_config_version: z.int().nullable().optional(),
  link_mode: LinkMode.default("ui"),
  quality_override_reason: z
    .string()
    .min(20)
    .max(500)
    .optional()
    .describe("Lý do vẫn xuất khi cổng chất lượng báo chặn (ghi nhật ký, không hiện cho khách)"),
});

export const ExportAccepted = model("ExportAccepted", z.object({ export_id: z.int() }));

export const ExportListItem = model(
  "ExportListItem",
  z.object({
    export_id: z.int(),
    format: ExportFormat,
    snapshot_seq: z.int(),
    status: ExportStatus,
    link_mode: LinkMode,
    created_at: datetime(),
    created_by: z.string().nullable(),
    download_url: z.string().nullable(),
    error: z.string().nullable().optional(),
  }),
);

export const ExportStatusOut = model(
  "ExportStatusOut",
  z.object({ status: ExportStatus, download_url: z.string().nullable(), error: z.string().nullable() }),
);

export const HumanTaskItem = model(
  "HumanTaskItem",
  z.object({
    id: z.int(),
    kind: HumanTaskKind,
    status: HumanTaskStatus,
    run_id: z.int().nullable(),
    run_label: z.string().nullable(),
    browser_profile_id: z.int().nullable(),
    browser_profile_label: z.string().nullable(),
    supplier_id: z.int().nullable(),
    supplier_name: z.string().nullable(),
    reason: z.string().nullable(),
    expires_at: nullableDatetime(),
    claimed_by: z.string().nullable(),
    claimed_by_user_id: z.int().nullable(),
    claimed_at: nullableDatetime(),
    created_at: datetime(),
  }),
);

export const VncClaim = model(
  "VncClaim",
  z.object({
    kind: z.literal("vnc"),
    task_id: z.int(),
    vnc_url: z.string().describe("Dạng `/vnc/<host>/<profile_id>`"),
    vnc_token: z.string(),
    browser_profile_id: z.int(),
    token_expires_at: datetime(),
    task_expires_at: nullableDatetime(),
  }),
);

export const LookupLinks = model(
  "LookupLinks",
  z.object({ qichacha: z.string(), tianyancha: z.string(), gsxt: z.string() }),
);

export const RegistryClaim = model(
  "RegistryClaim",
  z.object({
    kind: z.literal("registry"),
    supplier_id: z.int(),
    name: z.string().nullable(),
    legal_name: z.string().nullable(),
    uscc: z.string().nullable(),
    phones: z.array(z.string()),
    address: z.string().nullable(),
    source_urls: z.array(z.string()),
    lookup_links: LookupLinks,
  }),
);

export const HumanTaskClaim = z.discriminatedUnion("kind", [VncClaim, RegistryClaim]);

export const RegistryEntryCreate = inputModel(
  "RegistryEntryCreate",
  z
    .strictObject({
      supplier_id: z.int(),
      found: z.boolean(),
      uscc: z.string().length(18).nullable().optional(),
      legal_name: z.string().nullable().optional(),
      reg_status: z.string().nullable().optional(),
      founded_date: z.iso.date().nullable().optional(),
      business_scope: z.string().nullable().optional(),
      registered_address: z.string().nullable().optional(),
      source_site: RegistrySite,
      attachment_upload_id: z.int().nullable().optional(),
    })
    .refine((entry) => !entry.found || !!entry.uscc, { message: "found=true bắt buộc có uscc" }),
);

export const ResolveRequest = input("ResolveRequest", {
  registry_entry: RegistryEntryCreate.nullable().optional().describe("Bắt buộc với task `registry_lookup`"),
});

export const ManualLeadCreate = inputModel(
  "ManualLeadCreate",
  z
    .strictObject({
      run_id: z.int(),
      platform: LeadPlatform,
      url: z.url({ protocol: /^https?$/ }).nullable().optional(),
      account_id: z.string().max(200).nullable().optional(),
      display_name: z.string().max(200).nullable().optional(),
      note: z.string().max(2000).nullable().optional(),
    })
    .refine((lead) => !!lead.url || !!lead.account_id, { message: "Cần url hoặc account_id" }),
);

export const ManualLeadOut = model(
  "ManualLeadOut",
  z.object({
    id: z.int(),
    run_id: z.int(),
    platform: LeadPlatform,
    url: z.string().nullable(),
    account_id: z.string().nullable(),
    display_name: z.string().nullable(),
    note: z.string().nullable(),
    evidence_id: z.int().nullable(),
    created_at: datetime(),
  }),
);

const binary = () => z.string().meta({ format: "binary" });

/** multipart/form-data bodies; parsed by the handler, documented here. */
export const UploadForm = model(
  "UploadForm",
  z.object({ file: binary().describe("≤ 10 MB: csv, xlsx, png, jpg, webp, pdf") }),
);

export const ReferenceListForm = model(
  "ReferenceListForm",
  z.object({
    file: binary().describe("CSV/XLSX ≤ 20 000 dòng"),
    label: z.string().max(100),
    activate: z.boolean().default(false),
  }),
);

export const UploadOut = model("UploadOut", z.object({ upload_id: z.int() }));

export const SkippedRow = model("SkippedRow", z.object({ row: z.int(), reason: z.string() }));

export const ReferenceListUploadResult = model(
  "ReferenceListUploadResult",
  z.object({ list_id: z.int(), item_count: z.int(), skipped_rows: z.array(SkippedRow) }),
);

export const ReferenceListOut = model(
  "ReferenceListOut",
  z.object({ id: z.int(), label: z.string(), item_count: z.int(), is_active: z.boolean(), created_at: datetime() }),
);

export const ReferenceItemOut = model(
  "ReferenceItemOut",
  z.object({
    id: z.int(),
    kind: z.enum(["name", "shop", "domain", "phone", "wechat", "uscc"]),
    raw_value: z.string(),
    norm_value: z.string(),
  }),
);
export const ReferenceItemPage = page("ReferenceItemPage", ReferenceItemOut);
