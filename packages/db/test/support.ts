/**
 * Throw-away migrated databases on the dev/CI PostgreSQL (TEST_DATABASE_URL, default: compose dev).
 * Suites use `describe.skipIf(!pgAvailable)` so the unit run still works without a server.
 */
import { randomBytes } from "node:crypto";

import pg from "pg";

import { createDb, type Db } from "../src/kysely.ts";
import { migrate } from "../src/migrate.ts";
import { createPool } from "../src/pool.ts";

export const ADMIN_URL = process.env.TEST_DATABASE_URL ?? "postgresql://sourcinghub:sourcinghub@localhost:56432/sourcinghub";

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

export const pgAvailable = await reachable();
if (process.env.REQUIRE_TEST_SERVICES === "1" && !pgAvailable) {
  throw new Error("REQUIRE_TEST_SERVICES=1: PostgreSQL test không kết nối được; kiểm tra TEST_DATABASE_URL. Không bỏ qua integration tests.");
}

export interface TestDatabase {
  readonly url: string;
  readonly pool: pg.Pool;
  readonly db: Db;
  drop(): Promise<void>;
}

async function admin<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: ADMIN_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Creates an empty database; `migrated` also applies every migration. */
export async function createTestDatabase({ migrated = true } = {}): Promise<TestDatabase> {
  const name = `sourcing_test_${randomBytes(4).toString("hex")}`;
  await admin((client) => client.query(`CREATE DATABASE ${name}`));
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  if (migrated) {
    const client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    await migrate(client).finally(() => client.end());
  }
  const pool = createPool({ databaseUrl: url.toString(), schema: "sourcing", max: 12, onError: () => {} });
  const db = createDb(pool);
  return {
    url: url.toString(),
    pool,
    db,
    async drop() {
      await db.destroy();
      await admin((client) => client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    },
  };
}

/** Minimal valid `run` row for foreign keys. */
export async function insertRun(db: Db): Promise<number> {
  const row = await db
    .insertInto("run")
    .values({
      brand_keys: ["estee_lauder"],
      city_key: "guangzhou",
      supplier_types: ["trading"],
      sources: ["website"],
      config_versions: JSON.stringify({}),
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return Number(row.id);
}
