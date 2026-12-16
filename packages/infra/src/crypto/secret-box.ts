/**
 * Provider credentials at rest (`provider_secret`, SAD 09): AES-256-GCM under a key-encryption key
 * from the environment. The provider name is the additional authenticated data, so a ciphertext
 * copied onto another provider's row does not decrypt. Old KEK versions stay readable for rotation.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { loadSealedSecret, storeSealedSecret, type Executor, type SealedSecret } from "@sourcinghub/db";

const ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

function parseVersion(raw: string, name: string): number {
  const version = Number(raw);
  if (!Number.isInteger(version) || version < 1) throw new Error(`${name}: key version must be a positive integer, got "${raw}"`);
  return version;
}

export class SecretBox {
  constructor(
    private readonly keys: ReadonlyMap<number, Buffer>,
    private readonly currentVersion: number,
  ) {
    for (const [version, key] of keys) {
      if (key.length !== KEY_BYTES) throw new Error(`KEK v${version} must be ${KEY_BYTES} bytes`);
    }
    if (!keys.has(currentVersion)) throw new Error(`No KEK for current version ${currentVersion}`);
  }

  /**
   * `SECRETS_KEK` = base64 32-byte key (version `SECRETS_KEK_VERSION`, default 1).
   * `SECRETS_KEK_PREVIOUS` = comma-separated `version:base64` keys still accepted for decryption.
   */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): SecretBox {
    if (!env.SECRETS_KEK) throw new Error("SECRETS_KEK is not set");
    const current = parseVersion(env.SECRETS_KEK_VERSION ?? "1", "SECRETS_KEK_VERSION");
    const keys = new Map<number, Buffer>([[current, Buffer.from(env.SECRETS_KEK, "base64")]]);
    for (const entry of (env.SECRETS_KEK_PREVIOUS ?? "").split(",").filter(Boolean)) {
      const [version = "", key = ""] = entry.split(":");
      keys.set(parseVersion(version, "SECRETS_KEK_PREVIOUS"), Buffer.from(key, "base64"));
    }
    return new SecretBox(keys, current);
  }

  seal(plaintext: string, context: string): SealedSecret {
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.keys.get(this.currentVersion)!, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(context, "utf8"));
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return { ciphertext: Buffer.concat([body, cipher.getAuthTag()]), nonce, keyVersion: this.currentVersion };
  }

  open(sealed: SealedSecret, context: string): string {
    const key = this.keys.get(sealed.keyVersion);
    if (!key) throw new Error(`No KEK for version ${sealed.keyVersion}`);
    if (sealed.ciphertext.length < TAG_BYTES || sealed.nonce.length !== NONCE_BYTES) throw new Error("Malformed sealed secret");
    const decipher = createDecipheriv(ALGORITHM, key, sealed.nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(sealed.ciphertext.subarray(-TAG_BYTES));
    return Buffer.concat([decipher.update(sealed.ciphertext.subarray(0, -TAG_BYTES)), decipher.final()]).toString("utf8");
  }
}

/** Reads and writes provider secrets; plaintext never leaves this boundary except to the caller. */
export class SecretStore {
  constructor(
    private readonly db: Executor,
    private readonly box: SecretBox,
  ) {}

  async get(provider: string): Promise<string | null> {
    const sealed = await loadSealedSecret(this.db, provider);
    return sealed ? this.box.open(sealed, provider) : null;
  }

  async require(provider: string): Promise<string> {
    const secret = await this.get(provider);
    if (secret === null) throw new Error(`Secret "${provider}" is not configured`);
    return secret;
  }

  async put(provider: string, plaintext: string, updatedBy: number | null): Promise<void> {
    await storeSealedSecret(this.db, provider, this.box.seal(plaintext, provider), updatedBy);
  }
}
