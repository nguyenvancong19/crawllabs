import { sql } from "kysely";
import type { Db } from "../kysely.ts";
/** One invoice per external actor run; ownership never moves to a dataset replay. */
export async function recordApifyCost(db: Db, actorRunId: string, amount: number, billedAt?: Date): Promise<void> {
  if (!/^[A-Za-z0-9]+$/.test(actorRunId) || !Number.isFinite(amount) || amount < 0 || amount >= 1_000_000) throw new Error("Invalid Apify charge");
  await db.transaction().execute(async tx => {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${'apify-cost:'+actorRunId}))`.execute(tx);
    const owner=(await sql<{run_id:string; source:string}>`SELECT q.run_id,q.source FROM apify_request a JOIN query_log q ON q.id=a.query_log_id JOIN run r ON r.id=q.run_id WHERE a.actor_run_id=${actorRunId} AND r.criteria->'apify_replay' IS NULL ORDER BY q.id LIMIT 1`.execute(tx)).rows[0];
    if(!owner) throw new Error("Apify cost has no original owning run");
    const time=billedAt && Number.isFinite(billedAt.getTime()) ? billedAt : null;
    await sql`INSERT INTO api_usage(run_id,service,units,unit_kind,cost_usd,status,settled_at,created_at,external_ref)
      VALUES(${owner.run_id},${'apify:'+owner.source.replace('apify_','')},1,'actor_run',${amount},'committed',now(),coalesce(${time}::timestamptz,now()),${'apify:'+actorRunId})
      ON CONFLICT (external_ref) WHERE external_ref IS NOT NULL DO UPDATE SET cost_usd=EXCLUDED.cost_usd,settled_at=now()`.execute(tx);
    await sql`UPDATE apify_request a SET cost_usd=${amount},cost_status=CASE WHEN r.criteria->'apify_replay' IS NOT NULL THEN 'reused' ELSE 'synced' END,cost_checked_at=now(),cost_checks=cost_checks+1 FROM query_log q JOIN run r ON r.id=q.run_id WHERE a.query_log_id=q.id AND a.actor_run_id=${actorRunId}`.execute(tx);
  });
}
