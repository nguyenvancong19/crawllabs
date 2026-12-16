/**
 * Users, rotating refresh tokens, API keys and idempotency records (SAD 08 §8.1–8.2). Only hashes
 * of tokens and keys are stored; hashing and password checks live in the API.
 */
import { sql } from "kysely";

import type { Executor } from "../kysely.ts";

export type Role = "admin" | "operator" | "viewer";

export interface UserRecord {
  readonly id: number;
  readonly email: string;
  readonly role: Role;
  readonly isActive: boolean;
  readonly createdAt: Date;
}

interface UserRow {
  id: string;
  email: string;
  role: string;
  is_active: boolean;
  created_at: Date;
}

const toUser = (row: UserRow): UserRecord => ({ id: Number(row.id), email: row.email, role: row.role as Role, isActive: row.is_active, createdAt: row.created_at });
const USER_COLUMNS = ["id", "email", "role", "is_active", "created_at"] as const;

export async function createUser(db: Executor, input: { email: string; passwordHash: string; role: Role }): Promise<UserRecord> {
  const row = await db
    .insertInto("app_user")
    .values({ email: input.email.toLowerCase(), password_hash: input.passwordHash, role: input.role })
    .returning(USER_COLUMNS)
    .executeTakeFirstOrThrow();
  return toUser(row);
}

export async function findUserForLogin(db: Executor, email: string): Promise<(UserRecord & { passwordHash: string }) | null> {
  const row = await db.selectFrom("app_user").select([...USER_COLUMNS, "password_hash"]).where("email", "=", email.toLowerCase()).executeTakeFirst();
  return row ? { ...toUser(row), passwordHash: row.password_hash } : null;
}

export async function getUser(db: Executor, id: number): Promise<UserRecord | null> {
  const row = await db.selectFrom("app_user").select(USER_COLUMNS).where("id", "=", String(id)).executeTakeFirst();
  return row ? toUser(row) : null;
}

export async function listUsers(db: Executor): Promise<UserRecord[]> {
  const rows = await db.selectFrom("app_user").select(USER_COLUMNS).orderBy("id").execute();
  return rows.map(toUser);
}

/** Active admins; inside a transaction the rows stay locked, so two demotions cannot both pass. */
export async function countAdmins(db: Executor): Promise<number> {
  const rows = await db.selectFrom("app_user").select("id").where("role", "=", "admin").where("is_active", "=", true).forUpdate().execute();
  return rows.length;
}

export async function updateUser(db: Executor, id: number, patch: { role?: Role; isActive?: boolean; passwordHash?: string }): Promise<UserRecord | null> {
  const row = await db
    .updateTable("app_user")
    .set({
      ...(patch.role !== undefined && { role: patch.role }),
      ...(patch.isActive !== undefined && { is_active: patch.isActive }),
      ...(patch.passwordHash !== undefined && { password_hash: patch.passwordHash }),
      updated_at: sql`now()`,
    })
    .where("id", "=", String(id))
    .returning(USER_COLUMNS)
    .executeTakeFirst();
  return row ? toUser(row) : null;
}

// ─────────────────────────── refresh tokens ───────────────────────────

export async function insertRefreshToken(db: Executor, input: { userId: number; familyId: string; tokenHash: string; expiresAt: Date }): Promise<void> {
  await db
    .insertInto("refresh_token")
    .values({ user_id: input.userId, family_id: input.familyId, token_hash: input.tokenHash, expires_at: input.expiresAt })
    .execute();
}

export type RefreshOutcome =
  | { readonly kind: "ok"; readonly userId: number; readonly familyId: string }
  | { readonly kind: "reused"; readonly familyId: string }
  | { readonly kind: "invalid" };

/**
 * Consumes a refresh token (one use). A token presented a second time means it leaked: the whole
 * family is revoked (SAD 08 §8.2).
 */
export async function consumeRefreshToken(db: Executor, tokenHash: string): Promise<RefreshOutcome> {
  const row = await db
    .selectFrom("refresh_token")
    .select(["id", "user_id", "family_id", "expires_at", "revoked_at"])
    .where("token_hash", "=", tokenHash)
    .forUpdate()
    .executeTakeFirst();
  if (!row) return { kind: "invalid" };
  if (row.revoked_at) {
    await revokeTokenFamily(db, row.family_id);
    return { kind: "reused", familyId: row.family_id };
  }
  // Expired tokens are simply refused: marking them used would turn a later replay of a stale cookie
  // into a "reuse" that logs the user out everywhere.
  if (row.expires_at.getTime() < Date.now()) return { kind: "invalid" };
  await db.updateTable("refresh_token").set({ revoked_at: sql`now()` }).where("id", "=", row.id).execute();
  return { kind: "ok", userId: Number(row.user_id), familyId: row.family_id };
}

export async function revokeTokenFamily(db: Executor, familyId: string): Promise<void> {
  await db.updateTable("refresh_token").set({ revoked_at: sql`now()` }).where("family_id", "=", familyId).where("revoked_at", "is", null).execute();
}

export async function revokeUserTokens(db: Executor, userId: number): Promise<void> {
  await db.updateTable("refresh_token").set({ revoked_at: sql`now()` }).where("user_id", "=", String(userId)).where("revoked_at", "is", null).execute();
}

export async function revokeRefreshTokenByHash(db: Executor, tokenHash: string): Promise<void> {
  const row = await db.selectFrom("refresh_token").select("family_id").where("token_hash", "=", tokenHash).executeTakeFirst();
  if (row) await revokeTokenFamily(db, row.family_id);
}

// ─────────────────────────── API keys ───────────────────────────

export interface ApiKeyRecord {
  readonly id: number;
  readonly userId: number;
  readonly label: string;
  readonly scopes: readonly string[];
  readonly expiresAt: Date | null;
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

const KEY_COLUMNS = ["id", "user_id", "label", "scopes", "expires_at", "last_used_at", "revoked_at", "created_at"] as const;

const toKey = (row: { id: string; user_id: string; label: string; scopes: string[]; expires_at: Date | null; last_used_at: Date | null; revoked_at: Date | null; created_at: Date }): ApiKeyRecord => ({
  id: Number(row.id),
  userId: Number(row.user_id),
  label: row.label,
  scopes: row.scopes,
  expiresAt: row.expires_at,
  lastUsedAt: row.last_used_at,
  revokedAt: row.revoked_at,
  createdAt: row.created_at,
});

export async function createApiKey(db: Executor, input: { userId: number; label: string; keyHash: string; scopes: readonly string[]; expiresAt: Date | null }): Promise<ApiKeyRecord> {
  const row = await db
    .insertInto("api_key")
    .values({ user_id: input.userId, label: input.label, key_hash: input.keyHash, scopes: [...input.scopes], expires_at: input.expiresAt })
    .returning(KEY_COLUMNS)
    .executeTakeFirstOrThrow();
  return toKey(row);
}

export async function listApiKeys(db: Executor): Promise<ApiKeyRecord[]> {
  return (await db.selectFrom("api_key").select(KEY_COLUMNS).orderBy("id").execute()).map(toKey);
}

export async function revokeApiKey(db: Executor, id: number): Promise<boolean> {
  const result = await db.updateTable("api_key").set({ revoked_at: sql`now()` }).where("id", "=", String(id)).where("revoked_at", "is", null).executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
}

/** The active key's owner, touching `last_used_at`; null when unknown, revoked or expired. */
export async function useApiKey(db: Executor, keyHash: string): Promise<{ user: UserRecord; scopes: readonly string[] } | null> {
  const row = await db
    .updateTable("api_key")
    .set({ last_used_at: sql`now()` })
    .where("key_hash", "=", keyHash)
    .where("revoked_at", "is", null)
    .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", sql<Date>`now()`)]))
    .returning(["user_id", "scopes"])
    .executeTakeFirst();
  if (!row) return null;
  const user = await getUser(db, Number(row.user_id));
  return user ? { user, scopes: row.scopes } : null;
}

// ─────────────────────────── idempotency ───────────────────────────

export interface StoredResponse {
  readonly requestSha: string;
  readonly statusCode: number;
  readonly response: unknown;
}

export async function findIdempotent(db: Executor, userId: number, endpoint: string, key: string): Promise<StoredResponse | null> {
  const row = await db
    .selectFrom("idempotency_key")
    .select(["request_sha", "status_code", "response"])
    .where("user_id", "=", String(userId))
    .where("endpoint", "=", endpoint)
    .where("key", "=", key)
    .where("created_at", ">", sql<Date>`now() - interval '24 hours'`)
    .executeTakeFirst();
  return row ? { requestSha: row.request_sha, statusCode: row.status_code, response: row.response } : null;
}

/**
 * Reserves a key inside the caller's transaction. False when another request owns it: Postgres makes
 * a concurrent duplicate wait for the first transaction, so the stored response is readable then.
 */
export async function claimIdempotent(db: Executor, input: { userId: number; endpoint: string; key: string; requestSha: string }): Promise<boolean> {
  await db
    .deleteFrom("idempotency_key")
    .where("user_id", "=", String(input.userId))
    .where("endpoint", "=", input.endpoint)
    .where("key", "=", input.key)
    .where("created_at", "<=", sql<Date>`now() - interval '24 hours'`)
    .execute();
  const row = await db
    .insertInto("idempotency_key")
    .values({ user_id: input.userId, endpoint: input.endpoint, key: input.key, request_sha: input.requestSha, status_code: 0, response: "null" })
    .onConflict((oc) => oc.columns(["user_id", "endpoint", "key"]).doNothing())
    .returning("key")
    .executeTakeFirst();
  return row !== undefined;
}

export async function saveIdempotent(db: Executor, input: { userId: number; endpoint: string; key: string; requestSha: string; statusCode: number; response: unknown }): Promise<void> {
  await db
    .insertInto("idempotency_key")
    .values({
      user_id: input.userId,
      endpoint: input.endpoint,
      key: input.key,
      request_sha: input.requestSha,
      status_code: input.statusCode,
      response: JSON.stringify(input.response),
    })
    .onConflict((oc) =>
      oc.columns(["user_id", "endpoint", "key"]).doUpdateSet({
        request_sha: input.requestSha,
        status_code: input.statusCode,
        response: JSON.stringify(input.response),
        created_at: sql`now()`,
      }),
    )
    .execute();
}
