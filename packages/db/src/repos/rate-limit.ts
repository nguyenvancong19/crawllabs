/** Token buckets in PostgreSQL (SAD 04 §4.4). Never sleeps: callers reschedule by the returned wait. */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";

export interface Bucket {
  /** `src:<source>` | `dom:<domain>` | `llm:<provider>:rpm|tpm` | `serp:<provider>` */
  readonly key: string;
  readonly cost: number;
  readonly capacity: number;
  readonly refillPerSec: number;
}

/** 0 when the tokens were taken, otherwise the seconds to wait before retrying. */
export async function rateTake(db: Executor, bucket: Bucket): Promise<number> {
  const { rows } = await sql<{ wait: string }>`
    SELECT rate_take(${bucket.key}, ${bucket.cost}, ${bucket.capacity}, ${bucket.refillPerSec}) AS wait
  `.execute(db);
  return Number(rows[0]!.wait);
}

/**
 * Takes from every bucket in order; stops at the first one that is short and returns its wait.
 * Tokens already taken from earlier buckets are not refunded, so list the scarcest bucket first.
 */
export async function rateTakeAll(db: Executor, buckets: readonly Bucket[]): Promise<number> {
  for (const bucket of buckets) {
    const wait = await rateTake(db, bucket);
    if (wait > 0) return wait;
  }
  return 0;
}

/** Applies new capacity/refill from an activated config without resetting the available tokens. */
export async function configureBucket(db: Executor, key: string, capacity: number, refillPerSec: number): Promise<void> {
  await db
    .insertInto("rate_bucket")
    .values({ key, capacity, refill_per_sec: refillPerSec, tokens: capacity })
    .onConflict((oc) =>
      oc.column("key").doUpdateSet({
        capacity,
        refill_per_sec: refillPerSec,
        tokens: sql`LEAST(rate_bucket.tokens, ${capacity}::numeric)`,
      }),
    )
    .execute();
}
