/** Suppliers of a snapshot, supplier history and exports (SAD 08 §8.3 "Kết quả", "Export"). */
import type { ExportCreate, ExportListItem, QualityGateOut, SupplierDetail, SupplierHistoryItem, SupplierListItem } from "@sourcinghub/contracts";
import { qualityGate, sourcesConfigSchema, type QualityGate } from "@sourcinghub/core";
import {
  addJob,
  activeConfigIds,
  createExportFile,
  getExportView,
  getSupplierDetail,
  listRunExports,
  listSupplierViews,
  loadConfigVersions,
  loadSnapshotExport,
  resolveSnapshot,
  supplierHistory,
  type ExportView,
  type SupplierDetailView,
  type SupplierRowView,
  type SupplierSort,
} from "@sourcinghub/db";
import { gateSuppliersOf } from "@sourcinghub/export";
import type { z } from "zod";

import { currentUser } from "../auth/authorize.ts";
import { activeConfigBody, type AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import type { Handlers } from "../http/routes.ts";
import { decodeCursor, encodeCursor, iso, notFound } from "./format.ts";
import { activeKeywords, runLabel } from "./runs.ts";

const SIGNED_LINK_DAYS = 30;

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : typeof value === "string" ? [value] : []);
const text = (value: unknown): string | null => (typeof value === "string" ? value : Array.isArray(value) && typeof value[0] === "string" ? value[0] : null);

export function supplierItem(row: SupplierRowView): z.infer<typeof SupplierListItem> {
  const c = row.canonical;
  const platform = c["1688"] as Record<string, unknown> | undefined;
  const brandStatus = platform?.brand_status;
  return {
    supplier_id: row.supplierId,
    supplier_key: row.supplierKey,
    shortlist_rank: row.shortlistRank,
    in_shortlist: row.inShortlist,
    name: text(c.name),
    legal_name: text(c.legal_name),
    uscc: text(c.uscc),
    is_new: row.isNew,
    supplier_type: row.supplierType as z.infer<typeof SupplierListItem>["supplier_type"],
    type_reason: row.typeReason,
    score_total: row.scoreTotal,
    dedup_conflict: row.dedupConflict,
    region_status: row.regionStatus,
    risk_summary: row.risk,
    verification: row.verification as z.infer<typeof SupplierListItem>["verification"],
    phones: strings(c.phone),
    wechat_ids: strings(c.wechat),
    address: text(c.address),
    website: text(c.website) ?? text(c.domain) ?? text(platform?.shop_url),
    brands: strings(c.brands),
    ...((brandStatus === "unverified" || brandStatus === "confirmed") ? { brand_status: brandStatus } : {}),
    source_count: row.sourceCount,
    thumb_evidence_id: row.thumbEvidenceId,
    priority_group: row.priorityGroup as z.infer<typeof SupplierListItem>["priority_group"],
    follow_up: row.followUp as z.infer<typeof SupplierListItem>["follow_up"],
    contact_total: row.contactTotal,
    business_tags: [...row.businessTags],
  };
}

type Breakdown = Record<string, { weight?: number; s?: number; points?: number; reason?: string; claim_ids?: number[]; warning_count?: number; per_warning?: number }>;

function criteriaOut(criteria: Breakdown): z.infer<typeof SupplierDetail>["score"]["breakdown"] {
  return Object.fromEntries(
    Object.entries(criteria).map(([name, c]) => [
      name,
      { weight: c.weight ?? 0, s: Math.min(1, Math.max(0, c.s ?? 0)), points: c.points ?? 0, reason: c.reason ?? "", claim_ids: (c.claim_ids ?? []).map(Number) },
    ]),
  );
}

function scoreOut(total: number, raw: Readonly<Record<string, unknown>>): z.infer<typeof SupplierDetail>["score"] {
  const { penalty, ...criteria } = raw as Breakdown;
  return {
    total: Math.min(100, Math.max(0, total)),
    breakdown: criteriaOut(criteria),
    penalty: { warning_count: penalty?.warning_count ?? 0, per_warning: penalty?.per_warning ?? 0, points: penalty?.points ?? 0 },
  };
}

function contactsOut(contacts: NonNullable<SupplierDetailView["contacts"]>): NonNullable<z.infer<typeof SupplierDetail>["contacts"]> {
  type Point = NonNullable<z.infer<typeof SupplierDetail>["contacts"]>[number];
  return contacts.map((c) => ({
    kind: c.kind as Point["kind"],
    value: c.value,
    owner: c.owner as Point["owner"],
    provenance: c.provenance as Point["provenance"],
    confidence: c.confidence as Point["confidence"],
    claim_ids: [...c.claim_ids],
    sources: c.sources.map((s) => ({ url: s.url, group: s.group, quote: s.quote, collected_at: new Date(s.collected_at).toISOString() })),
  }));
}

async function snapshotOf(ctx: AppContext, runId: number, ref: string) {
  const snapshot = await resolveSnapshot(ctx.db, runId, ref === "latest" ? "latest" : Number(ref));
  if (!snapshot && ref !== "latest") notFound(`snapshot ${ref} của run #${runId}`);
  return snapshot;
}

async function exportItem(file: ExportView): Promise<z.infer<typeof ExportListItem>> {
  return {
    export_id: file.id,
    format: file.format as "xlsx" | "csv",
    snapshot_seq: file.snapshotSeq,
    status: file.status as "pending" | "ready" | "failed",
    link_mode: file.linkMode as "ui" | "signed",
    created_at: iso(file.createdAt),
    created_by: file.createdBy,
    download_url: file.status === "ready" && file.blobKey ? `/api/v1/exports/${file.id}/download` : null,
    error: file.error,
  };
}

const downloadName = (file: ExportView) => `sourcing-run${file.runId}-snapshot${file.snapshotSeq}-${file.id}.${file.format === "xlsx" ? "xlsx" : "zip"}`;

/**
 * The pre-delivery gate of a snapshot. Junk is judged with the active search filter (not the one
 * the run pinned): it checks what is about to be sent, so the latest blocklists apply.
 */
async function gateOf(ctx: AppContext, _runId: number, snapshotId: number): Promise<QualityGate> {
  const filter = sourcesConfigSchema.parse((await activeConfigBody(ctx.db, "sources")) ?? {}).website.serp_filter;
  return qualityGate(gateSuppliersOf((await loadSnapshotExport(ctx.db, snapshotId)).suppliers), filter);
}

export function resultHandlers(ctx: AppContext): Handlers {
  return {
    list_run_suppliers: async (request) => {
      const { run_id: runId } = request.params as { run_id: number };
      const q = request.query as {
        list: "short" | "long" | "outside";
        snapshot: string;
        type?: string;
        flag_level?: string;
        is_new?: boolean;
        verification?: string;
        group?: string;
        follow_up?: string;
        q?: string;
        sort: SupplierSort;
        cursor?: string;
        limit: number;
      };
      const snapshot = await snapshotOf(ctx, runId, q.snapshot);
      if (!snapshot) return { items: [], next_cursor: null, total: 0 };
      const offset = decodeCursor(q.cursor) ?? 0;
      const { items, total } = await listSupplierViews(
        ctx.db,
        snapshot.id,
        {
          list: q.list,
          ...(q.type && { type: q.type }),
          ...(q.flag_level && { flagLevel: q.flag_level }),
          ...(q.is_new !== undefined && { isNew: q.is_new }),
          ...(q.verification && { verification: q.verification }),
          ...(q.group && { group: q.group }),
          ...(q.follow_up && { followUp: q.follow_up }),
          ...(q.q && { q: q.q }),
        },
        q.sort,
        q.limit,
        offset,
      );
      const next = offset + items.length;
      return { items: items.map(supplierItem), next_cursor: next < total ? encodeCursor(next) : null, total };
    },

    get_run_supplier: async (request): Promise<z.infer<typeof SupplierDetail>> => {
      const { run_id: runId, supplier_id: supplierId } = request.params as { run_id: number; supplier_id: number };
      const { snapshot: ref } = request.query as { snapshot: string };
      const snapshot = (await snapshotOf(ctx, runId, ref)) ?? notFound(`snapshot của run #${runId}`);
      const detail = (await getSupplierDetail(ctx.db, snapshot.id, supplierId)) ?? notFound(`supplier #${supplierId} trong snapshot ${snapshot.seq}`);
      return {
        ...supplierItem(detail),
        canonical: { ...detail.canonical },
        verification_detail: Object.fromEntries(
          Object.entries(detail.verificationDetail).map(([field, v]) => [
            field,
            { status: v.status as "verified", value: v.value, source_groups: v.sourceGroups, claim_ids: v.claimIds },
          ]),
        ),
        risk_flags: detail.flags.map((f) => ({
          rule_id: f.ruleId,
          level: f.level as "critical" | "warning" | "check" | "note",
          message: f.message,
          claim_id: f.claimId,
          evidence_id: f.evidenceId,
          url: f.url,
          quote: f.quote,
          computed: f.computed,
        })),
        score: scoreOut(detail.scoreTotal, detail.breakdown),
        contact_breakdown: detail.contactBreakdown ? criteriaOut(detail.contactBreakdown as Breakdown) : null,
        contacts: detail.contacts ? contactsOut(detail.contacts) : null,
        claims: detail.claims.map((c) => ({
          id: c.id,
          field: c.field,
          raw_value: c.rawValue,
          norm_value: c.normValue,
          quote: c.quote,
          source_type: c.sourceType as z.infer<typeof SupplierDetail>["claims"][number]["source_type"],
          source_group: c.sourceGroup,
          evidence_id: c.evidenceId,
          url: c.url,
          collected_at: iso(c.collectedAt),
        })),
        registry_entry: null,
        open_registry_task_id: null,
      };
    },

    get_supplier_history: async (request): Promise<z.infer<typeof SupplierHistoryItem>[]> => {
      const { supplier_id: supplierId } = request.params as { supplier_id: number };
      const keywords = await activeKeywords(ctx.db);
      return (await supplierHistory(ctx.db, supplierId, currentUser(request).id)).map((h) => ({
        run_id: h.runId,
        run_label: runLabel({ id: h.runId, brandKeys: h.brandKeys, cityKey: h.cityKey }, keywords),
        snapshot_seq: h.snapshotSeq,
        score_total: h.scoreTotal,
        in_shortlist: h.inShortlist,
        supplier_type: h.supplierType as z.infer<typeof SupplierHistoryItem>["supplier_type"],
        created_at: iso(h.createdAt),
      }));
    },

    create_export: async (request) => {
      const { run_id: runId } = request.params as { run_id: number };
      const body = request.body as z.infer<typeof ExportCreate>;
      const snapshot = (await resolveSnapshot(ctx.db, runId, body.snapshot ?? "latest")) ?? notFound(`snapshot của run #${runId}`);
      if (body.link_mode === "signed" && !ctx.settings.EVIDENCE_LINK_SECRET) {
        throw new ApiError(409, "Link ký (signed) cần EVIDENCE_LINK_SECRET trên máy chủ.", "SIGNED_LINKS_DISABLED");
      }
      // A file that fails the quality gate is not made for the customer unless its owner says why.
      const gate = await gateOf(ctx, runId, snapshot.id);
      if (gate.verdict === "block") {
        const user = currentUser(request);
        if (!body.quality_override_reason) {
          throw new ApiError(409, `Kết quả chưa đạt kiểm tra chất lượng: ${gate.reasons.join("; ")}.`, "QUALITY_GATE_BLOCKED");
        }
        request.log.warn({ runId, snapshot: snapshot.seq, userId: user.id, reason: body.quality_override_reason, gate: gate.reasons }, "export despite failed quality gate");
      }
      const run = await ctx.db.selectFrom("run").select("config_versions").where("id", "=", String(runId)).executeTakeFirstOrThrow();
      const pinned = (run.config_versions as Record<string, number>).export;
      const versionId = body.export_config_version ?? pinned ?? (await activeConfigIds(ctx.db)).export;
      if (versionId === undefined) throw new ApiError(409, "Chưa có cấu hình export.", "NO_EXPORT_CONFIG");
      const [version] = await loadConfigVersions(ctx.db, [versionId]);
      if (version?.kind !== "export") {
        throw new ApiError(422, "export_config_version không phải một version cấu hình export.", "INVALID_INPUT", {
          errors: [{ path: "body.export_config_version", message: "Version không tồn tại hoặc không thuộc loại export" }],
        });
      }
      const exportId = await ctx.db.transaction().execute(async (tx) => {
        const id = await createExportFile(tx, {
          runId,
          snapshotId: snapshot.id,
          format: body.format,
          linkMode: body.link_mode,
          exportConfigVersionId: versionId,
          linkExpiresAt: body.link_mode === "signed" ? new Date(Date.now() + SIGNED_LINK_DAYS * 86_400_000) : null,
          createdBy: currentUser(request).id,
        });
        await addJob(tx, "export", { exportId: id }, { jobKey: `export:${id}`, maxAttempts: 3 });
        return id;
      });
      return { export_id: exportId };
    },

    get_run_quality_gate: async (request): Promise<z.infer<typeof QualityGateOut>> => {
      const { run_id: runId } = request.params as { run_id: number };
      const snapshot = (await resolveSnapshot(ctx.db, runId, "latest")) ?? notFound(`snapshot của run #${runId}`);
      const gate = await gateOf(ctx, runId, snapshot.id);
      return {
        snapshot_seq: snapshot.seq,
        verdict: gate.verdict,
        longlist: gate.longlist,
        relevant: gate.relevant,
        relevant_share: gate.relevantShare,
        shortlist_in_area: gate.shortlistInArea,
        junk: gate.junk.map((j) => ({ name: j.name, reason: j.reason })),
        reasons: [...gate.reasons],
      };
    },

    list_run_exports: async (request) => {
      const { run_id: runId } = request.params as { run_id: number };
      return Promise.all((await listRunExports(ctx.db, runId)).map((file) => exportItem(file)));
    },

    get_export: async (request) => {
      const { export_id: id } = request.params as { export_id: number };
      const file = (await getExportView(ctx.db, id)) ?? notFound(`export #${id}`);
      const item = await exportItem(file);
      return { status: item.status, download_url: item.download_url, error: file.error };
    },

    download_export: async (request, reply) => {
      const { export_id: id } = request.params as { export_id: number };
      const file = (await getExportView(ctx.db, id)) ?? notFound(`export #${id}`);
      if (file.status !== "ready" || !file.blobKey) throw new ApiError(409, file.error ?? "File đang được tạo. Vui lòng thử lại sau.", "EXPORT_NOT_READY");
      let body: Uint8Array;
      try { body = await ctx.blob.get(file.blobKey); }
      catch { throw new ApiError(503, "Không đọc được file từ kho lưu trữ. Kiểm tra MinIO/S3 và cấu hình kho của API/worker.", "EXPORT_STORAGE_UNAVAILABLE"); }
      return reply.header("content-disposition", `attachment; filename="${downloadName(file)}"`)
        .header("cache-control", "private, no-store").header("x-content-type-options", "nosniff")
        .type(file.format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/zip")
        .send(Buffer.from(body));
    },
  };
}

export { runLabel };
