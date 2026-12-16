/**
 * Forward-only SQL migrations (`migrations/NNNN_name.sql`), applied in name order.
 *
 * Each file runs in its own transaction under a session advisory lock, so concurrent deploys cannot
 * interleave. Applied files are recorded with their SHA-256; editing an applied migration fails the
 * run instead of silently diverging (write a new migration instead).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { ClientBase } from "pg";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations/", import.meta.url));
const FILE_PATTERN = /^\d{4}_[a-z0-9_]+\.sql$/;
/** Arbitrary constant shared by every migrator process. */
const LOCK_KEY = 726_314_001;

export interface Migration {
  readonly version: string;
  readonly sql: string;
  readonly sha256: string;
}

export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const files = readdirSync(dir).filter((name) => name.endsWith(".sql"));
  const misnamed = files.filter((name) => !FILE_PATTERN.test(name));
  if (misnamed.length > 0) throw new Error(`Migration files must be named NNNN_name.sql: ${misnamed.join(", ")}`);
  return files
    .sort()
    .map((name) => {
      const sql = readFileSync(`${dir}/${name}`, "utf8");
      return { version: name.replace(/\.sql$/, ""), sql, sha256: createHash("sha256").update(sql).digest("hex") };
    });
}

async function appliedMigrations(client: ClientBase): Promise<Map<string, string>> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migration (
      version    text PRIMARY KEY,
      sha256     text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  const { rows } = await client.query<{ version: string; sha256: string }>(
    "SELECT version, sha256 FROM public.schema_migration",
  );
  return new Map(rows.map((row) => [row.version, row.sha256]));
}

/**
 * A file that ends the transaction itself (COMMIT/ROLLBACK) would be applied without being recorded.
 * SAVEPOINT only works inside a transaction block, so it detects that and stops the run loudly.
 */
async function assertStillInTransaction(client: ClientBase, version: string): Promise<void> {
  try {
    await client.query("SAVEPOINT migration_end");
  } catch {
    throw new Error(`Migration ${version} ended the transaction itself; migrations must not COMMIT or ROLLBACK`);
  }
}

/** Applies pending migrations; returns the versions applied by this call. */
export async function migrate(client: ClientBase, migrations: readonly Migration[] = loadMigrations()): Promise<string[]> {
  await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
  try {
    const applied = await appliedMigrations(client);
    const pending: Migration[] = [];
    for (const migration of migrations) {
      const recorded = applied.get(migration.version);
      if (recorded === undefined) pending.push(migration);
      else if (recorded !== migration.sha256) throw new Error(`Migration ${migration.version} was modified after it was applied`);
    }
    for (const migration of pending) {
      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await assertStillInTransaction(client, migration.version);
        await client.query("INSERT INTO public.schema_migration (version, sha256) VALUES ($1, $2)", [
          migration.version,
          migration.sha256,
        ]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new Error(`Migration ${migration.version} failed: ${(error as Error).message}`, { cause: error });
      }
    }
    return pending.map((migration) => migration.version);
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
  }
}
