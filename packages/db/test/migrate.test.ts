/**
 * Runs the real migrations against a throw-away database on the dev server
 * (TEST_DATABASE_URL, default: the compose dev Postgres). Skipped when no server is reachable.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadMigrations, migrate } from "../src/migrate.ts";
import { createPool } from "../src/pool.ts";

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? "postgresql://sourcinghub:sourcinghub@localhost:56432/sourcinghub";
const EXPECTED_TABLES = 44; // 0016 adds email_verification

async function reachable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 2_000 });
  try {
    await client.connect();
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await reachable();

describe.skipIf(!available)("migrations (PostgreSQL)", () => {
  const dbName = `sourcing_test_${randomBytes(4).toString("hex")}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  let client: pg.Client;

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(ADMIN_URL);
    url.pathname = `/${dbName}`;
    client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
  });

  afterAll(async () => {
    await client?.end();
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  it("creates the full schema and is idempotent", async () => {
    expect(await migrate(client)).toEqual(["0001_initial", "0002_rule_claims", "0003_extract_attempts", "0004_profile_session_checks", "0005_active_hours_json_null", "0006_supplier_region_status", "0007_run_owner_index", "0008_brand_owner_type", "0008_nexscope_requests", "0009_proxy_label", "0010_lead_scoring", "0011_serp_cache", "0012_risk_flag_check_level", "0013_query_origin_pack", "0014_apify_receipts", "0015_apify_costs", "0016_saas_accounts", "0017_reference_owner"]);
    expect(await migrate(client)).toEqual([]);

    const { rows } = await client.query<{ count: string }>(
      "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'sourcing' AND table_type = 'BASE TABLE'",
    );
    expect(Number(rows[0]!.count)).toBe(EXPECTED_TABLES);
  });

  it("refuses an applied migration whose content changed", async () => {
    const edited = loadMigrations().map((m) => ({ ...m, sha256: "0".repeat(64) }));

    await expect(migrate(client, edited)).rejects.toThrow(/was modified/);
  });

  it("rolls back a failing migration and records nothing", async () => {
    const broken = [...loadMigrations(), { version: "9999_broken", sql: "CREATE TABLE sourcing.x (); SELECT 1/0;", sha256: "x" }];

    await expect(migrate(client, broken)).rejects.toThrow(/9999_broken failed/);
    const { rows } = await client.query("SELECT 1 FROM public.schema_migration WHERE version = '9999_broken'");
    const table = await client.query("SELECT to_regclass('sourcing.x') AS t");
    expect(rows).toHaveLength(0);
    expect(table.rows[0].t).toBeNull();
  });

  it("stops when a migration ends the transaction itself", async () => {
    const committing = [...loadMigrations(), { version: "9998_commits", sql: "CREATE TABLE sourcing.y (); COMMIT;", sha256: "y" }];

    await expect(migrate(client, committing)).rejects.toThrow(/must not COMMIT or ROLLBACK/);
    const { rows } = await client.query("SELECT 1 FROM public.schema_migration WHERE version = '9998_commits'");
    expect(rows).toHaveLength(0);
  });

  it("sets schema, timeouts and an error listener on pooled sessions", async () => {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${dbName}`;
    const pool = createPool({ databaseUrl: url.toString(), schema: "sourcing", max: 1, statementTimeoutMs: 1234, onError: () => {} });
    try {
      const { rows } = await pool.query<{ search_path: string; statement_timeout: string }>(
        "SELECT current_setting('search_path') AS search_path, current_setting('statement_timeout') AS statement_timeout",
      );
      expect(rows[0]).toEqual({ search_path: "sourcing,public", statement_timeout: "1234ms" });
      expect(pool.listenerCount("error")).toBe(1);
    } finally {
      await pool.end();
    }
    expect(() => createPool({ databaseUrl: ADMIN_URL, schema: "bad;drop", onError: () => {} })).toThrow(/Invalid schema/);
  });
});

describe("loadMigrations", () => {
  it("refuses SQL files that would never be applied", () => {
    const dir = mkdtempSync(join(tmpdir(), "migrations-"));
    writeFileSync(join(dir, "0001_ok.sql"), "SELECT 1;");
    writeFileSync(join(dir, "2_bad.sql"), "SELECT 1;");

    expect(() => loadMigrations(dir)).toThrow(/2_bad\.sql/);
  });
});
