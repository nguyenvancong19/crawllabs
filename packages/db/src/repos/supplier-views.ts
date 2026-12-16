/** Read models of suppliers in a snapshot (SAD 08 §8.3 "Kết quả"): list rows, detail, history. */
import { sql, type SqlBool } from "kysely";

import type { Executor } from "../kysely.ts";
import type { PersistedContact } from "./snapshots.ts";

export interface SupplierRowView {
  readonly supplierId: number;
  readonly supplierKey: string;
  readonly shortlistRank: number | null;
  readonly inShortlist: boolean;
  readonly isNew: boolean;
  readonly supplierType: string;
  readonly typeReason: string;
  readonly dedupConflict: boolean;
  readonly regionStatus: "match" | "outside" | "unknown";
  readonly canonical: Readonly<Record<string, unknown>>;
  readonly scoreTotal: number;
  readonly risk: { critical: number; warning: number; check: number; note: number };
  readonly verification: Readonly<Record<string, string>>;
  readonly sourceCount: number;
  readonly thumbEvidenceId: number | null;
  /** Lead scoring (v2) only: null / empty for snapshots scored the legacy way. */
  readonly contactTotal: number | null;
  readonly businessTags: readonly string[];
  readonly priorityGroup: string | null;
  readonly followUp: string | null;
}

export interface SupplierFilters {
  readonly list: "short" | "long" | "outside";
  readonly type?: string;
  readonly flagLevel?: string;
  readonly isNew?: boolean;
  readonly verification?: string;
  readonly group?: string;
  readonly followUp?: string;
  readonly q?: string;
}

export type SupplierSort = "-score" | "score" | "rank" | "name" | "group";

interface SupplierRow {
  supplier_id: string;
  supplier_key: string;
  shortlist_rank: number | null;
  in_shortlist: boolean;
  is_new: boolean;
  supplier_type: string;
  type_reason: string;
  dedup_conflict: boolean;
  region_status: "match" | "outside" | "unknown";
  canonical: Record<string, unknown>;
  total: string | null;
  contact_total: string | null;
  business_tags: string[];
  priority_group: string | null;
  follow_up: string | null;
  critical: string;
  warning: string;
  check: string;
  note: string;
  verification: Record<string, string> | null;
  source_count: string;
  thumb_evidence_id: string | null;
}

const SUPPLIER_VIEW = (snapshotId: number) => sql`
  SELECT sv.supplier_id, s.supplier_key, sv.shortlist_rank, sv.in_shortlist, sv.is_new, sv.supplier_type, sv.type_reason,
         sv.dedup_conflict, sv.region_status, sv.canonical, sc.total, sc.contact_total, sv.business_tags, sv.priority_group, sv.follow_up,
         coalesce(rf.critical, 0) AS critical, coalesce(rf.warning, 0) AS warning, coalesce(rf."check", 0) AS "check", coalesce(rf.note, 0) AS note,
         ve.verification, coalesce(cl.source_count, 0) AS source_count, sh.evidence_id AS thumb_evidence_id
  FROM supplier_version sv
  JOIN supplier s ON s.id = sv.supplier_id
  LEFT JOIN score sc ON sc.snapshot_id = sv.snapshot_id AND sc.supplier_id = sv.supplier_id
  LEFT JOIN LATERAL (
    SELECT count(*) FILTER (WHERE level = 'critical') AS critical,
           count(*) FILTER (WHERE level = 'warning') AS warning,
           count(*) FILTER (WHERE level = 'check') AS "check",
           count(*) FILTER (WHERE level = 'note') AS note
    FROM risk_flag WHERE snapshot_id = sv.snapshot_id AND supplier_id = sv.supplier_id
  ) rf ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_object_agg(field, status) AS verification
    FROM verification WHERE snapshot_id = sv.snapshot_id AND supplier_id = sv.supplier_id
  ) ve ON true
  LEFT JOIN LATERAL (
    SELECT count(DISTINCT c.source_group) AS source_count
    FROM supplier_claim x JOIN claim c ON c.id = x.claim_id
    WHERE x.snapshot_id = sv.snapshot_id AND x.supplier_id = sv.supplier_id
  ) cl ON true
  LEFT JOIN LATERAL (
    SELECT e.id AS evidence_id
    FROM supplier_claim x JOIN claim c ON c.id = x.claim_id JOIN evidence e ON e.id = c.evidence_id
    JOIN evidence_blob b ON b.sha256 = e.blob_sha256
    WHERE x.snapshot_id = sv.snapshot_id AND x.supplier_id = sv.supplier_id AND b.key_thumb IS NOT NULL AND b.shot_status = 'done'
    ORDER BY e.id LIMIT 1
  ) sh ON true
  WHERE sv.snapshot_id = ${snapshotId}`;

function toRow(row: SupplierRow): SupplierRowView {
  return {
    supplierId: Number(row.supplier_id),
    supplierKey: row.supplier_key,
    shortlistRank: row.shortlist_rank,
    inShortlist: row.in_shortlist,
    isNew: row.is_new,
    supplierType: row.supplier_type,
    typeReason: row.type_reason,
    dedupConflict: row.dedup_conflict,
    regionStatus: row.region_status,
    canonical: row.canonical,
    scoreTotal: Number(row.total ?? 0),
    risk: { critical: +row.critical, warning: +row.warning, check: +row.check, note: +row.note },
    verification: row.verification ?? {},
    sourceCount: Number(row.source_count),
    thumbEvidenceId: row.thumb_evidence_id === null ? null : Number(row.thumb_evidence_id),
    contactTotal: row.contact_total === null ? null : Number(row.contact_total),
    businessTags: row.business_tags,
    priorityGroup: row.priority_group,
    followUp: row.follow_up,
  };
}

function filterSql(f: SupplierFilters) {
  const like = f.q ? `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const parts = [
    f.list === "short" ? sql`sub.in_shortlist` : f.list === "outside" ? sql`sub.region_status = 'outside'` : sql`sub.region_status <> 'outside'`,
    f.type ? sql`sub.supplier_type = ${f.type}` : null,
    f.flagLevel
      ? sql`(CASE ${f.flagLevel} WHEN 'critical' THEN sub.critical WHEN 'warning' THEN sub.warning WHEN 'check' THEN sub."check" ELSE sub.note END) > 0`
      : null,
    f.group ? sql`sub.priority_group = ${f.group}` : null,
    f.followUp ? sql`sub.follow_up = ${f.followUp}` : null,
    f.isNew !== undefined ? sql`sub.is_new = ${f.isNew}` : null,
    f.verification ? sql`EXISTS (SELECT 1 FROM jsonb_each_text(coalesce(sub.verification, '{}')) v WHERE v.value = ${f.verification})` : null,
    like
      ? sql`(sub.canonical->>'name' ILIKE ${like} OR sub.canonical->>'legal_name' ILIKE ${like} OR sub.canonical->>'uscc' ILIKE ${like} OR sub.supplier_key ILIKE ${like})`
      : null,
  ].filter((p) => p !== null);
  return parts.length === 0 ? sql<SqlBool>`true` : sql<SqlBool>`${sql.join(parts, sql` AND `)}`;
}

const ORDER: Readonly<Record<SupplierSort, ReturnType<typeof sql>>> = {
  "-score": sql`sub.total DESC NULLS LAST, sub.supplier_id`,
  score: sql`sub.total ASC NULLS FIRST, sub.supplier_id`,
  rank: sql`sub.shortlist_rank ASC NULLS LAST, sub.total DESC NULLS LAST, sub.supplier_id`,
  name: sql`sub.canonical->>'name' ASC NULLS LAST, sub.supplier_id`,
  group: sql`sub.priority_group ASC NULLS LAST, sub.total DESC NULLS LAST, sub.contact_total DESC NULLS LAST, sub.supplier_id`,
};

/** Offset paging: snapshots are immutable, so offsets are stable. */
export async function listSupplierViews(
  db: Executor,
  snapshotId: number,
  filters: SupplierFilters,
  sort: SupplierSort,
  limit: number,
  offset: number,
): Promise<{ items: SupplierRowView[]; total: number }> {
  const where = filterSql(filters);
  const { rows } = await sql<SupplierRow & { total_count: string }>`
    SELECT sub.*, count(*) OVER () AS total_count FROM (${SUPPLIER_VIEW(snapshotId)}) sub WHERE ${where} ORDER BY ${ORDER[sort]} LIMIT ${limit} OFFSET ${offset}`.execute(db);
  if (rows.length > 0 || offset === 0) return { items: rows.map(toRow), total: Number(rows[0]?.total_count ?? 0) };
  // Past the last page: count without the row payload.
  const count = await sql<{ n: string }>`SELECT count(*) AS n FROM (${SUPPLIER_VIEW(snapshotId)}) sub WHERE ${where}`.execute(db);
  return { items: [], total: Number(count.rows[0]!.n) };
}

export interface SupplierDetailView extends SupplierRowView {
  readonly verificationDetail: Readonly<Record<string, { status: string; value: string | null; sourceGroups: string[]; claimIds: number[] }>>;
  readonly flags: readonly {
    ruleId: string;
    level: string;
    message: string;
    claimId: number | null;
    evidenceId: number | null;
    url: string | null;
    quote: string | null;
    computed: Record<string, unknown> | null;
  }[];
  readonly breakdown: Readonly<Record<string, unknown>>;
  readonly contactBreakdown: Readonly<Record<string, unknown>> | null;
  /** As persisted by `persistSnapshot` (snake_case JSON), lead scoring only. */
  readonly contacts: readonly PersistedContact[] | null;
  readonly claims: readonly {
    id: number;
    field: string;
    rawValue: string;
    normValue: string | null;
    quote: string;
    sourceType: string;
    sourceGroup: string;
    evidenceId: number;
    url: string | null;
    collectedAt: Date;
  }[];
}

export async function getSupplierDetail(db: Executor, snapshotId: number, supplierId: number): Promise<SupplierDetailView | null> {
  const { rows } = await sql<SupplierRow>`SELECT * FROM (${SUPPLIER_VIEW(snapshotId)}) sub WHERE sub.supplier_id = ${supplierId}`.execute(db);
  if (!rows[0]) return null;
  const sid = String(snapshotId);
  const sup = String(supplierId);
  const verifications = await db.selectFrom("verification").selectAll().where("snapshot_id", "=", sid).where("supplier_id", "=", sup).execute();
  const flags = await db
    .selectFrom("risk_flag as f")
    .leftJoin("claim as c", "c.id", "f.claim_id")
    .leftJoin("evidence as e", "e.id", "c.evidence_id")
    .select(["f.rule_id", "f.level", "f.message", "f.claim_id", "f.computed", "c.quote", "c.evidence_id", "e.final_url", "e.url"])
    .where("f.snapshot_id", "=", sid)
    .where("f.supplier_id", "=", sup)
    .orderBy("f.id")
    .execute();
  const score = await db.selectFrom("score").select(["breakdown", "contact_breakdown"]).where("snapshot_id", "=", sid).where("supplier_id", "=", sup).executeTakeFirst();
  const version = await db.selectFrom("supplier_version").select("contacts").where("snapshot_id", "=", sid).where("supplier_id", "=", sup).executeTakeFirst();
  const claims = await db
    .selectFrom("supplier_claim as x")
    .innerJoin("claim as c", "c.id", "x.claim_id")
    .innerJoin("evidence as e", "e.id", "c.evidence_id")
    .select(["c.id", "c.field", "c.raw_value", "c.norm_value", "c.quote", "c.source_type", "c.source_group", "c.evidence_id", "c.collected_at", "e.final_url", "e.url"])
    .where("x.snapshot_id", "=", sid)
    .where("x.supplier_id", "=", sup)
    .orderBy("c.field")
    .orderBy("c.id")
    .execute();
  return {
    ...toRow(rows[0]),
    verificationDetail: Object.fromEntries(
      verifications.map((v) => [v.field, { status: v.status, value: v.value, sourceGroups: v.source_groups, claimIds: v.claim_ids.map(Number) }]),
    ),
    flags: flags.map((f) => ({
      ruleId: f.rule_id,
      level: f.level,
      message: f.message,
      claimId: f.claim_id === null ? null : Number(f.claim_id),
      evidenceId: f.evidence_id === null ? null : Number(f.evidence_id),
      url: f.final_url ?? f.url,
      quote: f.quote,
      computed: (f.computed as Record<string, unknown> | null) ?? null,
    })),
    breakdown: (score?.breakdown as Record<string, unknown> | undefined) ?? {},
    contactBreakdown: (score?.contact_breakdown as Record<string, unknown> | null | undefined) ?? null,
    contacts: (version?.contacts as PersistedContact[] | null | undefined) ?? null,
    claims: claims.map((c) => ({
      id: Number(c.id),
      field: c.field,
      rawValue: c.raw_value,
      normValue: c.norm_value,
      quote: c.quote,
      sourceType: c.source_type,
      sourceGroup: c.source_group,
      evidenceId: Number(c.evidence_id),
      url: c.final_url ?? c.url,
      collectedAt: c.collected_at,
    })),
  };
}

export interface SupplierHistoryView {
  readonly runId: number;
  readonly brandKeys: readonly string[];
  readonly cityKey: string;
  readonly snapshotSeq: number;
  readonly scoreTotal: number;
  readonly inShortlist: boolean;
  readonly supplierType: string;
  readonly createdAt: Date;
}

/** The supplier in the latest snapshot of every run it appeared in, newest run first. */
export async function supplierHistory(db: Executor, supplierId: number, createdBy?: number): Promise<SupplierHistoryView[]> {
  const { rows } = await sql<{
    run_id: string;
    brand_keys: string[];
    city_key: string;
    seq: number;
    total: string | null;
    in_shortlist: boolean;
    supplier_type: string;
    created_at: Date;
  }>`
    SELECT DISTINCT ON (rs.run_id) rs.run_id, r.brand_keys, r.city_key, rs.seq, sc.total, sv.in_shortlist, sv.supplier_type, rs.created_at
    FROM supplier_version sv
    JOIN run_snapshot rs ON rs.id = sv.snapshot_id
    JOIN run r ON r.id = rs.run_id
    LEFT JOIN score sc ON sc.snapshot_id = sv.snapshot_id AND sc.supplier_id = sv.supplier_id
    WHERE sv.supplier_id = ${supplierId}
      ${createdBy !== undefined ? sql`AND r.created_by = ${createdBy}` : sql``}
    ORDER BY rs.run_id DESC, rs.seq DESC`.execute(db);
  return rows.map((r) => ({
    runId: Number(r.run_id),
    brandKeys: r.brand_keys,
    cityKey: r.city_key,
    snapshotSeq: r.seq,
    scoreTotal: Number(r.total ?? 0),
    inShortlist: r.in_shortlist,
    supplierType: r.supplier_type,
    createdAt: r.created_at,
  }));
}
