/**
 * The customer's lists of known suppliers (PL03 #3). One list may be active: new runs pin it
 * (run.reference_list_id), so a run keeps the list it was compared with.
 */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";

export interface ReferenceListRecord {
  readonly id: number;
  readonly label: string;
  readonly itemCount: number;
  readonly isActive: boolean;
  readonly createdAt: Date;
}

export interface NewReferenceItem {
  readonly kind: "name" | "shop" | "domain" | "phone" | "wechat" | "uscc";
  readonly rawValue: string;
  readonly normValue: string;
}

const INSERT_CHUNK = 1_000;

type ListRow = { id: string; label: string; item_count: number; is_active: boolean; created_at: Date };
const toRecord = (row: ListRow): ReferenceListRecord => ({
  id: Number(row.id), label: row.label, itemCount: row.item_count, isActive: row.is_active, createdAt: row.created_at,
});

/** Stores the list and its items (one row per kind + value) and returns the list id. */
export async function createReferenceList(
  db: Executor,
  input: { label: string; createdBy: number | null; items: readonly NewReferenceItem[] },
): Promise<{ listId: number; itemCount: number }> {
  const list = await db
    .insertInto("reference_list")
    .values({ label: input.label, created_by: input.createdBy })
    .returning("id")
    .executeTakeFirstOrThrow();
  const listId = Number(list.id);
  for (let i = 0; i < input.items.length; i += INSERT_CHUNK) {
    const chunk = input.items.slice(i, i + INSERT_CHUNK).map((item) => ({ list_id: listId, kind: item.kind, raw_value: item.rawValue, norm_value: item.normValue }));
    await db.insertInto("reference_list_item").values(chunk).onConflict((oc) => oc.columns(["list_id", "kind", "norm_value"]).doNothing()).execute();
  }
  const counted = await db.selectFrom("reference_list_item").select(sql<string>`count(*)`.as("n")).where("list_id", "=", String(listId)).executeTakeFirstOrThrow();
  const itemCount = Number(counted.n);
  await db.updateTable("reference_list").set({ item_count: itemCount }).where("id", "=", String(listId)).execute();
  return { listId, itemCount };
}

export async function listReferenceLists(db: Executor, userId: number): Promise<ReferenceListRecord[]> {
  const rows = await db.selectFrom("reference_list").select(["id", "label", "item_count", "is_active", "created_at"]).where("created_by", "=", String(userId)).orderBy("id", "desc").execute();
  return rows.map(toRecord);
}

export async function getReferenceList(db: Executor, listId: number, userId?: number): Promise<ReferenceListRecord | null> {
  let query = db.selectFrom("reference_list").select(["id", "label", "item_count", "is_active", "created_at"]).where("id", "=", String(listId));
  if (userId !== undefined) query = query.where("created_by", "=", String(userId));
  const row = await query.executeTakeFirst();
  return row ? toRecord(row) : null;
}

export async function listReferenceItems(db: Executor, listId: number, offset: number, limit: number) {
  const rows = await db
    .selectFrom("reference_list_item")
    .select(["id", "kind", "raw_value", "norm_value"])
    .where("list_id", "=", String(listId))
    .orderBy("id")
    .offset(offset)
    .limit(limit + 1)
    .execute();
  return {
    items: rows.slice(0, limit).map((r) => ({ id: Number(r.id), kind: r.kind as NewReferenceItem["kind"], rawValue: r.raw_value, normValue: r.norm_value })),
    hasMore: rows.length > limit,
  };
}

/**
 * Makes `listId` the only active list. Two statements because the unique index allows one active
 * row at any moment; the transaction lock keeps two concurrent activations from interleaving.
 * Call inside a transaction.
 */
export async function activateReferenceList(db: Executor, listId: number, userId: number): Promise<boolean> {
  await sql`SELECT pg_advisory_xact_lock(hashtext('reference_list.activate'), hashtext(${String(userId)}))`.execute(db);
  if (!(await getReferenceList(db, listId, userId))) return false;
  await db.updateTable("reference_list").where("created_by", "=", String(userId)).set({ is_active: false }).where("is_active", "=", true).where("id", "<>", String(listId)).execute();
  const result = await db.updateTable("reference_list").where("created_by", "=", String(userId)).set({ is_active: true }).where("id", "=", String(listId)).executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
}
