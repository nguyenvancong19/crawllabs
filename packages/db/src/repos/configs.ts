/**
 * Versioned configuration (SAD 07 §7.3). Bodies are immutable; one active version per kind; a run
 * pins the version ids it was created with. `seedConfigVersions` installs the repo defaults once.
 */
import { createHash } from "node:crypto";

import type { Executor } from "../kysely.ts";

export const CONFIG_KINDS = ["keywords", "sources", "llm", "classify", "risk", "scoring", "export", "budget", "notify"] as const;
export type ConfigKind = (typeof CONFIG_KINDS)[number];

export interface ConfigVersion {
  readonly id: number;
  readonly kind: ConfigKind;
  readonly body: unknown;
  readonly schemaVer: string;
  readonly sha256: string;
}

/** Canonical JSON (sorted keys) so equal bodies hash equally whatever the YAML formatting. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function configSha256(body: unknown): string {
  return createHash("sha256").update(canonicalJson(body), "utf8").digest("hex");
}

/** Stores a version (or returns the existing one with the same body) and optionally activates it. */
export async function saveConfigVersion(
  db: Executor,
  kind: ConfigKind,
  body: Record<string, unknown>,
  options: { activate?: boolean; note?: string | null; createdBy?: number | null } = {},
): Promise<ConfigVersion> {
  const sha256 = configSha256(body);
  const schemaVer = String(body.schema_ver ?? "1");
  await db
    .insertInto("config_version")
    .values({ kind, body: JSON.stringify(body), schema_ver: schemaVer, sha256, note: options.note ?? null, created_by: options.createdBy ?? null })
    .onConflict((oc) => oc.columns(["kind", "sha256"]).doNothing())
    .execute();
  const row = await db
    .selectFrom("config_version")
    .select(["id", "kind", "body", "schema_ver", "sha256"])
    .where("kind", "=", kind)
    .where("sha256", "=", sha256)
    .executeTakeFirstOrThrow();
  if (options.activate) await activateConfigVersion(db, kind, Number(row.id));
  return { id: Number(row.id), kind, body: row.body, schemaVer: row.schema_ver, sha256: row.sha256 };
}

/**
 * Two statements: the "one active per kind" unique index is checked row by row, so flipping both
 * rows in one UPDATE can fail depending on row order.
 */
export async function activateConfigVersion(db: Executor, kind: ConfigKind, id: number): Promise<void> {
  await db.updateTable("config_version").set({ is_active: false }).where("kind", "=", kind).where("is_active", "=", true).where("id", "!=", String(id)).execute();
  await db.updateTable("config_version").set({ is_active: true }).where("kind", "=", kind).where("id", "=", String(id)).execute();
}

export async function activeConfigIds(db: Executor): Promise<Partial<Record<ConfigKind, number>>> {
  const rows = await db.selectFrom("config_version").select(["kind", "id"]).where("is_active", "=", true).execute();
  return Object.fromEntries(rows.map((row) => [row.kind, Number(row.id)]));
}

export async function loadConfigVersions(db: Executor, ids: readonly number[]): Promise<ConfigVersion[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .selectFrom("config_version")
    .select(["id", "kind", "body", "schema_ver", "sha256"])
    .where("id", "in", ids.map(String))
    .execute();
  return rows.map((row) => ({ id: Number(row.id), kind: row.kind as ConfigKind, body: row.body, schemaVer: row.schema_ver, sha256: row.sha256 }));
}

/** Installs and activates the given bodies for kinds that have no active version yet. */
export const SEED_NOTE = "seed from config/defaults";

/**
 * Installs the repo defaults. A kind whose active version is still an untouched seed follows the
 * repo when its default file changes (new fields, new labels); once someone saved their own
 * version, the defaults never override it. Runs keep the versions they were pinned to.
 */
export async function seedConfigVersions(db: Executor, bodies: Partial<Record<ConfigKind, Record<string, unknown>>>): Promise<ConfigKind[]> {
  const active = await db.selectFrom("config_version").select(["kind", "sha256", "note"]).where("is_active", "=", true).execute();
  const seeded: ConfigKind[] = [];
  for (const kind of CONFIG_KINDS) {
    const body = bodies[kind];
    if (!body) continue;
    const current = active.find((row) => row.kind === kind);
    if (current && (current.note !== SEED_NOTE || current.sha256 === configSha256(body))) continue;
    await saveConfigVersion(db, kind, body, { activate: true, note: SEED_NOTE });
    seeded.push(kind);
  }
  return seeded;
}

export interface ConfigVersionInfo extends ConfigVersion {
  readonly isActive: boolean;
  readonly note: string | null;
  readonly createdBy: string | null;
  readonly createdAt: Date;
}

function infoQuery(db: Executor) {
  return db
    .selectFrom("config_version as c")
    .leftJoin("app_user as u", "u.id", "c.created_by")
    .select(["c.id", "c.kind", "c.body", "c.schema_ver", "c.sha256", "c.is_active", "c.note", "c.created_at", "u.email"]);
}

const toInfo = (row: Awaited<ReturnType<ReturnType<typeof infoQuery>["execute"]>>[number]): ConfigVersionInfo => ({
  id: Number(row.id),
  kind: row.kind as ConfigKind,
  body: row.body,
  schemaVer: row.schema_ver,
  sha256: row.sha256,
  isActive: row.is_active,
  note: row.note,
  createdBy: row.email,
  createdAt: row.created_at,
});

export async function listConfigVersions(db: Executor, kind: ConfigKind, limit = 100): Promise<ConfigVersionInfo[]> {
  return (await infoQuery(db).where("c.kind", "=", kind).orderBy("c.id", "desc").limit(limit).execute()).map(toInfo);
}

export async function getConfigVersionInfo(db: Executor, id: number): Promise<ConfigVersionInfo | null> {
  const row = await infoQuery(db).where("c.id", "=", String(id)).executeTakeFirst();
  return row ? toInfo(row) : null;
}

export async function activeConfigVersions(db: Executor): Promise<ConfigVersionInfo[]> {
  return (await infoQuery(db).where("c.is_active", "=", true).execute()).map(toInfo);
}
