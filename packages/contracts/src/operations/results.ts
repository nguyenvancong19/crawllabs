import { z } from "zod";

import { FollowUp, PriorityGroup, RiskLevel, SupplierType, VerificationStatus } from "../common.ts";
import { operations } from "../operation.ts";
import { ContentUrl, EvidenceKind, EvidenceMeta, SupplierDetail, SupplierHistoryItem, SupplierListPage } from "../suppliers.ts";
import { ExportAccepted, ExportCreate, ExportListItem, ExportStatusOut } from "../work.ts";
import { cursor, id, limit, pathOf, snapshotRef } from "./params.ts";

const runPath = pathOf({ run_id: id() });
const evidencePath = pathOf({ evidence_id: id() });

export const resultOperations = operations("results", [
  {
    operationId: "list_run_suppliers",
    method: "get",
    path: "/runs/{run_id}/suppliers",
    minRole: "viewer",
    params: runPath,
    query: z.object({
      list: z.enum(["short", "long", "outside"]).default("short").describe("short: shortlist · long: trong hoặc chưa rõ khu vực · outside: chắc chắn ở ngoài khu vực đã chọn"),
      snapshot: snapshotRef(),
      type: SupplierType.optional(),
      flag_level: RiskLevel.optional(),
      is_new: z.boolean().optional(),
      verification: VerificationStatus.optional(),
      group: PriorityGroup.optional(),
      follow_up: FollowUp.optional(),
      q: z.string().max(200).optional(),
      sort: z.enum(["-score", "score", "rank", "name", "group"]).default("-score"),
      cursor: cursor(),
      limit: limit(100, 500),
    }),
    response: SupplierListPage,
  },
  {
    operationId: "get_run_supplier",
    method: "get",
    path: "/runs/{run_id}/suppliers/{supplier_id}",
    minRole: "viewer",
    params: pathOf({ run_id: id(), supplier_id: id() }),
    query: z.object({ snapshot: snapshotRef() }),
    response: SupplierDetail,
  },
  {
    operationId: "get_supplier_history",
    method: "get",
    path: "/suppliers/{supplier_id}/history",
    minRole: "viewer",
    params: pathOf({ supplier_id: id() }),
    response: z.array(SupplierHistoryItem),
  },
  {
    operationId: "get_evidence",
    method: "get",
    path: "/evidence/{evidence_id}",
    minRole: "viewer",
    params: evidencePath,
    response: EvidenceMeta,
  },
  {
    operationId: "get_evidence_content",
    method: "get",
    path: "/evidence/{evidence_id}/content",
    minRole: "viewer",
    params: evidencePath,
    query: z.object({
      kind: EvidenceKind.default("shot"),
      format: z.enum(["redirect", "json"]).default("redirect"),
      view: z.literal("sandbox").optional(),
      token: z.string().optional().describe("Token ký sẵn cho link Excel chế độ `signed`"),
    }),
    response: ContentUrl,
    responseNotes: { 302: "Chuyển hướng tới presigned URL" },
  },
  {
    operationId: "create_export",
    method: "post",
    path: "/runs/{run_id}/exports",
    minRole: "operator",
    status: 202,
    params: runPath,
    body: ExportCreate,
    response: ExportAccepted,
  },
  {
    operationId: "list_run_exports",
    method: "get",
    path: "/runs/{run_id}/exports",
    minRole: "viewer",
    params: runPath,
    response: z.array(ExportListItem),
  },
  {
    operationId: "download_export",
    method: "get",
    path: "/exports/{export_id}/download",
    minRole: "viewer",
    params: pathOf({ export_id: id() }),
    response: z.string().meta({ format: "binary" }),
    responseMediaType: "application/octet-stream",
  },
  {
    operationId: "get_export",
    method: "get",
    path: "/exports/{export_id}",
    minRole: "viewer",
    params: pathOf({ export_id: id() }),
    response: ExportStatusOut,
  },
]);
