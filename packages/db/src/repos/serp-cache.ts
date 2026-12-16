/** Search results shared across runs (`serp_cache`): a repeated query is not paid for twice. */
import { createHash } from "node:crypto";

import { sql } from "kysely";

import type { Executor } from "../kysely.ts";

export interface SerpCacheKey {
  readonly source: string;
  readonly locationCode: number;
  readonly languageCode: string;
  readonly depth: number;
  /** Exactly what was sent (query text, round suffix, `site:` filter). */
  readonly keyword: string;
}

export interface CachedSerp<T> {
  readonly id: number;
  readonly items: readonly T[];
  readonly costUsd: number;
  readonly fetchedAt: Date;
}

const normalized = (keyword: string) => keyword.normalize("NFKC").trim();
const keywordSha = (keyword: string) => createHash("sha256").update(normalized(keyword), "utf8").digest("hex");

/** The newest stored answer to this exact query, if it is at most `maxAgeDays` old. */
export async function findSerpCache<T>(db: Executor, key: SerpCacheKey, maxAgeDays: number): Promise<CachedSerp<T> | null> {
  const row = await db
    .selectFrom("serp_cache")
    .select(["id", "items", "cost_usd", "fetched_at"])
    .where("source", "=", key.source)
    .where("location_code", "=", key.locationCode)
    .where("language_code", "=", key.languageCode)
    .where("depth", "=", key.depth)
    .where("keyword_sha256", "=", keywordSha(key.keyword))
    .where("fetched_at", ">=", sql<Date>`now() - make_interval(days => ${maxAgeDays})`)
    .executeTakeFirst();
  return row ? { id: Number(row.id), items: row.items as T[], costUsd: Number(row.cost_usd), fetchedAt: row.fetched_at } : null;
}

/** Stores (or refreshes) the answer a query just paid for. */
export async function saveSerpCache(db: Executor, key: SerpCacheKey, items: readonly unknown[], costUsd: number, queryLogId: number): Promise<void> {
  const values = { items: JSON.stringify(items), cost_usd: costUsd, query_log_id: String(queryLogId), fetched_at: sql<Date>`now()` };
  await db
    .insertInto("serp_cache")
    .values({
      source: key.source, location_code: key.locationCode, language_code: key.languageCode, depth: key.depth,
      keyword_sha256: keywordSha(key.keyword), keyword: normalized(key.keyword), ...values,
    })
    .onConflict((oc) => oc.columns(["source", "location_code", "language_code", "depth", "keyword_sha256"]).doUpdateSet(values))
    .execute();
}
