/**
 * Spend reservations in `api_usage` (SAD 04 §4.4, HĐ 6.3). A reservation is checked and inserted
 * under a transaction-scoped advisory lock per budget group, so parallel workers can never push the
 * run or the month past its cap. Services are named `<group>:<detail>` (`llm:deepseek`,
 * `serp:dataforseo:baidu`); the group selects the cap.
 */
import { sql } from "kysely";

import type { Db, Executor } from "../kysely.ts";

export interface BudgetLimits {
  readonly perRunUsd: number;
  readonly perMonthUsd: number;
  readonly warnRatio: number;
}

export interface ReserveRequest {
  readonly runId: number | null;
  readonly service: string;
  readonly estimatedUsd: number;
  readonly units: number;
  readonly unitKind: string;
}

export type ReserveResult =
  | { readonly ok: true; readonly reservationId: number; readonly warn: "run" | "month" | null }
  | { readonly ok: false; readonly scope: "run" | "month"; readonly usedUsd: number; readonly limitUsd: number };

export function budgetGroup(service: string): string {
  const group = service.split(":", 1)[0];
  if (!group || group === service) throw new Error(`Service must be "<group>:<detail>": ${service}`);
  return group;
}

async function spent(db: Executor, group: string, runId: number | null): Promise<{ run: number; month: number }> {
  const like = `${group}:%`;
  const { rows } = await sql<{ run: string; month: string }>`
    SELECT
      coalesce(sum(cost_usd) FILTER (WHERE ${runId}::bigint IS NOT NULL AND run_id = ${runId}::bigint), 0) AS run,
      coalesce(sum(cost_usd) FILTER (WHERE created_at >= date_trunc('month', now())), 0) AS month
    FROM api_usage
    WHERE service LIKE ${like} AND status IN ('reserved', 'committed')
  `.execute(db);
  return { run: Number(rows[0]!.run), month: Number(rows[0]!.month) };
}

export async function reserveBudget(db: Db, request: ReserveRequest, limits: BudgetLimits): Promise<ReserveResult> {
  const group = budgetGroup(request.service);
  return db.transaction().execute(async (tx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`budget:${group}`}))`.execute(tx);
    const used = await spent(tx, group, request.runId);
    const nextRun = used.run + request.estimatedUsd;
    const nextMonth = used.month + request.estimatedUsd;
    if (request.runId !== null && nextRun > limits.perRunUsd) {
      return { ok: false, scope: "run", usedUsd: used.run, limitUsd: limits.perRunUsd } as const;
    }
    if (nextMonth > limits.perMonthUsd) return { ok: false, scope: "month", usedUsd: used.month, limitUsd: limits.perMonthUsd } as const;
    const row = await tx
      .insertInto("api_usage")
      .values({
        run_id: request.runId,
        service: request.service,
        units: request.units,
        unit_kind: request.unitKind,
        cost_usd: request.estimatedUsd,
        status: "reserved",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const warn =
      request.runId !== null && nextRun >= limits.perRunUsd * limits.warnRatio
        ? "run"
        : nextMonth >= limits.perMonthUsd * limits.warnRatio
          ? "month"
          : null;
    return { ok: true, reservationId: Number(row.id), warn } as const;
  });
}

/** Turns a reservation into the real charge. Only `reserved` rows change, so settling twice is harmless. */
export async function commitBudget(db: Executor, reservationId: number, costUsd: number, units: number): Promise<void> {
  await db
    .updateTable("api_usage")
    .set({ status: "committed", cost_usd: costUsd, units, settled_at: sql`now()` })
    .where("id", "=", String(reservationId))
    .where("status", "=", "reserved")
    .execute();
}

/** Charges what was reserved (the price is unknown, e.g. after a crash): the estimate of that moment. */
export async function settleReservation(db: Executor, reservationId: number, units: number): Promise<void> {
  await db
    .updateTable("api_usage")
    .set({ status: "committed", units, settled_at: sql`now()` })
    .where("id", "=", String(reservationId))
    .where("status", "=", "reserved")
    .execute();
}

export async function releaseBudget(db: Executor, reservationId: number): Promise<void> {
  await db
    .updateTable("api_usage")
    .set({ status: "released", cost_usd: 0, settled_at: sql`now()` })
    .where("id", "=", String(reservationId))
    .where("status", "=", "reserved")
    .execute();
}

/** `prune`: reservations left behind by crashed workers stop counting against the cap. */
export async function releaseStaleReservations(db: Executor, olderThanS: number = 3_600): Promise<number> {
  const result = await db
    .updateTable("api_usage")
    .set({ status: "released", cost_usd: 0, settled_at: sql`now()` })
    .where("status", "=", "reserved")
    .where("created_at", "<", sql<Date>`now() - make_interval(secs => ${olderThanS})`)
    .executeTakeFirst();
  return Number(result.numUpdatedRows);
}

/** Reserved + committed spend of a run in a budget group (for reporting, e.g. `budget.exceeded`). */
export async function runSpendUsd(db: Executor, runId: number, group: string): Promise<number> {
  return (await spent(db, group, runId)).run;
}
