/**
 * Snapshots (SAD 04 W4, 07 §7.1, ADR 0002): the pure `recompute` reads every claim of the run and
 * returns ranked suppliers; this module loads its inputs and persists the result as an immutable
 * `run_snapshot` with per-supplier versions, claim links, verification, risk flags and scores.
 */
import type { Claim, IsoDate, ReferenceItem, RegistryInfo, Snapshot, SupplierResult } from "@sourcinghub/core";
import { sql } from "kysely";

import type { Executor, Tx } from "../kysely.ts";
import { appendRunEvent } from "./run-events.ts";

const CHUNK = 500;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/** Every claim collected for the run, as the pure pipeline expects them. */
export async function loadRunClaims(db: Executor, runId: number): Promise<Claim[]> {
  const rows = await db
    .selectFrom("claim as c")
    .innerJoin("evidence as e", "e.id", "c.evidence_id")
    .select([
      "c.id",
      "c.evidence_id",
      "c.field",
      "c.raw_value",
      "c.norm_value",
      "c.quote",
      "c.source_type",
      "c.source_group",
      "c.collected_at",
      "c.attrs",
      "e.final_url",
      "e.url",
    ])
    .where("e.run_id", "=", String(runId))
    .orderBy("c.id")
    .execute();
  return rows.map((row) => ({
    id: Number(row.id),
    evidenceId: Number(row.evidence_id),
    field: row.field,
    rawValue: row.raw_value,
    normValue: row.norm_value,
    quote: row.quote,
    sourceType: row.source_type,
    sourceGroup: row.source_group,
    // One origin of one entity: a site, a directory listing group, a 1688 shop (SAD 05 §5.5).
    mentionKey: row.source_group,
    collectedAt: row.collected_at.toISOString(),
    url: row.final_url ?? row.url,
    attrs: row.attrs as Record<string, unknown>,
  }));
}

/** Latest registry lookup per supplier, keyed by supplier key (manual entries, SAD 05 §5.8). */
export async function loadRegistryEntries(db: Executor): Promise<Map<string, RegistryInfo>> {
  const rows = await db
    .selectFrom("registry_entry as r")
    .innerJoin("supplier as s", "s.id", "r.supplier_id")
    .distinctOn("r.supplier_id")
    .select(["s.supplier_key", "r.found", "r.uscc", "r.legal_name", "r.reg_status", "r.founded_date", "r.business_scope", "r.registered_address"])
    .orderBy("r.supplier_id")
    .orderBy("r.entered_at", "desc")
    .execute();
  return new Map(
    rows.map((row) => [
      row.supplier_key,
      {
        found: row.found,
        uscc: row.uscc,
        legalName: row.legal_name,
        regStatus: row.reg_status,
        foundedDate: row.founded_date === null ? null : String(row.founded_date).slice(0, 10),
        businessScope: row.business_scope,
        registeredAddress: row.registered_address,
      },
    ]),
  );
}

/** Items of the run's reference list, or of the active list when the run did not pin one. */
export async function loadReferenceItems(db: Executor, listId: number | null): Promise<ReferenceItem[]> {
  let query = db.selectFrom("reference_list_item as i").innerJoin("reference_list as l", "l.id", "i.list_id").select(["i.kind", "i.norm_value"]);
  query = listId === null ? query.where("l.is_active", "=", true) : query.where("l.id", "=", String(listId));
  const rows = await query.execute();
  return rows.map((row) => ({ kind: row.kind as ReferenceItem["kind"], normValue: row.norm_value }));
}

export type SnapshotTrigger = "incremental" | "recompute" | "finalize";

export interface SnapshotCounts {
  readonly suppliers: number;
  readonly shortlist: number;
  readonly new: number;
  readonly critical: number;
  /** Contact-bearing clusters dropped because no page mentioned a target brand. */
  readonly excluded_no_brand: number;
}

export function snapshotCounts(snapshot: Snapshot): SnapshotCounts {
  const s = snapshot.suppliers;
  return {
    suppliers: s.length,
    shortlist: s.filter((x) => x.shortlistRank !== null).length,
    new: s.filter((x) => x.isNew).length,
    critical: s.filter((x) => x.flags.some((f) => f.level === "critical")).length,
    excluded_no_brand: snapshot.excludedNoBrand,
  };
}

export interface PersistOptions {
  readonly runId: number;
  readonly trigger: SnapshotTrigger;
  readonly configVersions: Readonly<Record<string, number>>;
  readonly requestId?: string | null;
  /** Incremental snapshots identical to the previous one are skipped (no churn for the UI). */
  readonly skipIfUnchanged?: boolean;
}

export interface PersistedSnapshot {
  readonly snapshotId: number;
  readonly seq: number;
  readonly created: boolean;
  readonly counts: SnapshotCounts;
}

async function upsertSuppliers(tx: Tx, runId: number, keys: readonly string[]): Promise<Map<string, number>> {
  const ids = new Map<string, number>();
  for (const part of chunks(keys)) {
    const rows = await tx
      .insertInto("supplier")
      .values(part.map((key) => ({ supplier_key: key, first_seen_run: runId, last_seen_run: runId })))
      .onConflict((oc) => oc.column("supplier_key").doUpdateSet({ last_seen_run: runId }))
      .returning(["id", "supplier_key"])
      .execute();
    for (const row of rows) ids.set(row.supplier_key, Number(row.id));
  }
  return ids;
}

function criteriaJson(breakdown: SupplierResult["score"]["breakdown"]): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(breakdown).map(([name, c]) => [name, { weight: c.weight, s: c.s, points: c.points, reason: c.reason, claim_ids: c.claimIds }]),
  );
}

function breakdownJson(supplier: SupplierResult): string {
  const { breakdown, penalty } = supplier.score;
  return JSON.stringify({ ...criteriaJson(breakdown), penalty: { warning_count: penalty.warningCount, per_warning: penalty.perWarning, points: penalty.points } });
}

function scoreRow(snapshotId: number, supplierId: number, supplier: SupplierResult) {
  const { contact } = supplier.score;
  return {
    snapshot_id: snapshotId,
    supplier_id: supplierId,
    total: supplier.score.total,
    breakdown: breakdownJson(supplier),
    contact_total: contact?.total ?? null,
    contact_breakdown: contact ? JSON.stringify(criteriaJson(contact.breakdown)) : null,
  };
}

/** `supplier_version.contacts`: core `ContactPoint`s in snake_case. */
export interface PersistedContact {
  readonly kind: string;
  readonly value: string;
  readonly owner: string;
  readonly provenance: string;
  readonly confidence: string;
  readonly claim_ids: readonly number[];
  readonly sources: readonly { readonly url: string | null; readonly group: string; readonly quote: string; readonly collected_at: string }[];
}

function contactsJson(supplier: SupplierResult): string | null {
  if (!supplier.contacts) return null;
  return JSON.stringify(supplier.contacts.map((p): PersistedContact => ({
    kind: p.kind, value: p.value, owner: p.owner, provenance: p.provenance, confidence: p.confidence, claim_ids: p.claimIds,
    sources: p.sources.map((s) => ({ url: s.url, group: s.group, quote: s.quote, collected_at: s.collectedAt })),
  })));
}

async function insertRows(tx: Tx, snapshotId: number, suppliers: readonly SupplierResult[], ids: ReadonlyMap<string, number>): Promise<void> {
  const id = (s: SupplierResult) => ids.get(s.supplierKey)!;
  for (const part of chunks(suppliers)) {
    await tx
      .insertInto("supplier_version")
      .values(
        part.map((s) => ({
          snapshot_id: snapshotId,
          supplier_id: id(s),
          canonical: JSON.stringify(s.record),
          supplier_type: s.decision.label,
          type_source: s.decision.source,
          type_reason: s.decision.reason,
          is_new: s.isNew,
          new_match: s.newMatch ? JSON.stringify(s.newMatch) : null,
          in_shortlist: s.shortlistRank !== null,
          shortlist_rank: s.shortlistRank,
          dedup_conflict: s.dedupConflict,
          region_status: s.regionStatus,
          business_tags: [...(s.businessTags ?? [])],
          contacts: contactsJson(s),
          priority_group: s.priorityGroup ?? null,
          follow_up: s.followUp ?? null,
        })),
      )
      .execute();
    await tx.insertInto("score").values(part.map((s) => scoreRow(snapshotId, id(s), s))).execute();
  }
  const claimLinks = suppliers.flatMap((s) => s.claimIds.map((claimId) => ({ snapshot_id: snapshotId, supplier_id: id(s), claim_id: claimId })));
  for (const part of chunks(claimLinks)) await tx.insertInto("supplier_claim").values(part).execute();
  const verifications = suppliers.flatMap((s) =>
    Object.values(s.verification).map((v) => ({
      snapshot_id: snapshotId,
      supplier_id: id(s),
      field: v!.field,
      status: v!.status,
      value: v!.value,
      source_groups: [...v!.sourceGroups],
      claim_ids: v!.claimIds.map(String),
    })),
  );
  for (const part of chunks(verifications)) await tx.insertInto("verification").values(part).execute();
  const flags = suppliers.flatMap((s) =>
    s.flags.map((f) => ({
      snapshot_id: snapshotId,
      supplier_id: id(s),
      rule_id: f.ruleId,
      level: f.level,
      message: f.message,
      claim_id: f.claimId,
      computed: JSON.stringify(f.computed),
    })),
  );
  for (const part of chunks(flags)) await tx.insertInto("risk_flag").values(part).execute();
}

/** Persists a snapshot atomically; returns the existing latest one when unchanged and allowed to skip. */
export async function persistSnapshot(db: Executor, snapshot: Snapshot, options: PersistOptions): Promise<PersistedSnapshot> {
  const run = async (tx: Tx): Promise<PersistedSnapshot> => {
    // Serialises snapshot numbering per run, whatever queue the caller runs in.
    await tx.selectFrom("run").select("id").where("id", "=", String(options.runId)).forUpdate().executeTakeFirstOrThrow();
    const latest = await tx
      .selectFrom("run_snapshot")
      .select(["id", "seq", "result_sha256", "counts"])
      .where("run_id", "=", String(options.runId))
      .orderBy("seq", "desc")
      .executeTakeFirst();
    const counts = snapshotCounts(snapshot);
    if (options.skipIfUnchanged && latest && latest.result_sha256 === snapshot.resultSha256) {
      return { snapshotId: Number(latest.id), seq: latest.seq, created: false, counts };
    }
    const seq = (latest?.seq ?? 0) + 1;
    const row = await tx
      .insertInto("run_snapshot")
      .values({
        run_id: options.runId,
        seq,
        config_versions: JSON.stringify(options.configVersions),
        is_final: options.trigger === "finalize",
        trigger: options.trigger,
        request_id: options.requestId ?? null,
        result_sha256: snapshot.resultSha256,
        counts: JSON.stringify(counts),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const snapshotId = Number(row.id);
    const ids = await upsertSuppliers(tx, options.runId, [...new Set(snapshot.suppliers.map((s) => s.supplierKey))]);
    await insertRows(tx, snapshotId, snapshot.suppliers, ids);
    if (counts.suppliers > 0) {
      const partial = await tx
        .updateTable("run")
        .set({ status: "partial" })
        .where("id", "=", String(options.runId))
        .where("status", "=", "running")
        .executeTakeFirst();
      if (Number(partial.numUpdatedRows) > 0) {
        await appendRunEvent(tx, options.runId, { type: "run.status_changed", run_id: options.runId, status: "partial" });
      }
    }
    await appendRunEvent(tx, options.runId, {
      type: "run.snapshot_updated",
      run_id: options.runId,
      seq,
      trigger: options.trigger,
      request_id: options.requestId ?? null,
      counts,
    });
    return { snapshotId, seq, created: true, counts };
  };
  return db.isTransaction ? run(db as Tx) : db.transaction().execute(run);
}

export interface PipelineCounts {
  readonly queriesActive: number;
  readonly queriesWaitingHuman: number;
  readonly queriesBlocked: number;
  readonly extractSkippedBudget: number;
  readonly queriesSkippedBudget: number;
  readonly hitsPending: number;
  readonly extractPending: number;
  readonly openHumanTasks: number;
}

export async function pipelineCounts(db: Executor, runId: number): Promise<PipelineCounts> {
  const { rows } = await sql<Record<keyof PipelineCounts, string>>`
    SELECT
      (SELECT count(*) FROM query_log WHERE run_id = ${runId} AND status IN ('pending', 'scheduled', 'running')) AS "queriesActive",
      (SELECT count(*) FROM query_log WHERE run_id = ${runId} AND status = 'waiting_human') AS "queriesWaitingHuman",
      (SELECT count(*) FROM query_log WHERE run_id = ${runId} AND status = 'blocked') AS "queriesBlocked",
      (SELECT count(*) FROM query_log WHERE run_id = ${runId} AND status = 'skipped' AND reason_code = 'BUDGET_EXCEEDED') AS "queriesSkippedBudget",
      (SELECT coalesce(sum((payload->>'pages')::int), 0) FROM run_event
        WHERE run_id = ${runId} AND type = 'budget.exceeded' AND payload->>'service' = 'llm') AS "extractSkippedBudget",
      (SELECT count(*) FROM raw_hit WHERE run_id = ${runId} AND fetch_status = 'pending') AS "hitsPending",
      (SELECT count(*) FROM extract_pending WHERE run_id = ${runId}) AS "extractPending",
      (SELECT count(*) FROM human_task WHERE run_id = ${runId} AND status IN ('open', 'claimed')) AS "openHumanTasks"
  `.execute(db);
  const r = rows[0]!;
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)])) as unknown as PipelineCounts;
}

/** running/partial → completed | completed_with_pending, once. */
export async function completeRun(db: Executor, runId: number, status: "completed" | "completed_with_pending"): Promise<boolean> {
  const result = await db
    .updateTable("run")
    .set({ status, finished_at: sql`now()` })
    .where("id", "=", String(runId))
    .where("status", "in", ["running", "partial"])
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) return false;
  await appendRunEvent(db, runId, { type: "run.status_changed", run_id: runId, status });
  return true;
}

export function todayOf(run: { readonly startedAt: Date | null }): IsoDate {
  return (run.startedAt ?? new Date()).toISOString().slice(0, 10);
}
