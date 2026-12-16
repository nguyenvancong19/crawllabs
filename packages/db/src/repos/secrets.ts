/** Encrypted provider credentials (`provider_secret`); encryption lives in `@sourcinghub/infra` (SecretBox). */
import type { Executor } from "../kysely.ts";

export interface SealedSecret {
  readonly ciphertext: Buffer;
  readonly nonce: Buffer;
  readonly keyVersion: number;
}

export async function loadSealedSecret(db: Executor, provider: string): Promise<SealedSecret | null> {
  const row = await db
    .selectFrom("provider_secret")
    .select(["ciphertext", "nonce", "key_version"])
    .where("provider", "=", provider)
    .executeTakeFirst();
  return row ? { ciphertext: row.ciphertext, nonce: row.nonce, keyVersion: row.key_version } : null;
}

export async function storeSealedSecret(db: Executor, provider: string, sealed: SealedSecret, updatedBy: number | null): Promise<void> {
  const values = {
    ciphertext: sealed.ciphertext,
    nonce: sealed.nonce,
    key_version: sealed.keyVersion,
    updated_by: updatedBy,
    updated_at: new Date(),
  };
  await db
    .insertInto("provider_secret")
    .values({ provider, ...values })
    .onConflict((oc) => oc.column("provider").doUpdateSet(values))
    .execute();
}
