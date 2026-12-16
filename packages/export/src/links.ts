/**
 * Evidence links in exported files (SAD 05 §5.11). `ui` links open the web UI, which handles login;
 * `signed` links carry a read-only HMAC token bound to the export and an expiry, for recipients
 * without an account. The API verifies tokens with `verifyEvidenceToken`.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type LinkMode = "ui" | "signed";

export type EvidenceKind = "shot" | "html";

function signature(secret: string, evidenceId: number, kind: EvidenceKind, exportId: number, expiresAt: number): string {
  return createHmac("sha256", secret).update(`evidence:${evidenceId}:${kind}:${exportId}:${expiresAt}`).digest("base64url");
}

export function signEvidenceToken(secret: string, evidenceId: number, kind: EvidenceKind, exportId: number, expiresAt: Date): string {
  const exp = Math.floor(expiresAt.getTime() / 1_000);
  return `${exportId}.${exp}.${signature(secret, evidenceId, kind, exportId, exp)}`;
}

const TOKEN = /^([1-9]\d{0,15})\.([1-9]\d{0,11})\.([A-Za-z0-9_-]{43})$/;

/**
 * The export id the token was issued for, or null when forged, for another evidence or kind, or
 * expired. The caller must still check that export (exists, not revoked) before serving content.
 */
export function verifyEvidenceToken(secret: string, evidenceId: number, kind: EvidenceKind, token: string, now: Date = new Date()): number | null {
  const parts = TOKEN.exec(token);
  if (!parts) return null;
  const exportId = Number(parts[1]);
  const exp = Number(parts[2]);
  if (exp * 1_000 < now.getTime()) return null;
  const expected = Buffer.from(signature(secret, evidenceId, kind, exportId, exp));
  const given = Buffer.from(parts[3]!);
  return expected.length === given.length && timingSafeEqual(expected, given) ? exportId : null;
}

export interface LinkOptions {
  readonly mode: LinkMode;
  readonly publicBaseUrl: string;
  readonly exportId: number;
  readonly secret?: string;
  readonly expiresAt?: Date;
}

export function evidenceLink(evidenceId: number, options: LinkOptions, kind: EvidenceKind = "shot"): string {
  const base = options.publicBaseUrl.replace(/\/+$/, "");
  if (options.mode === "ui") return `${base}/evidence/${evidenceId}?kind=${kind}`;
  if (!options.secret || !options.expiresAt) throw new Error("signed evidence links need a secret and an expiry");
  const token = signEvidenceToken(options.secret, evidenceId, kind, options.exportId, options.expiresAt);
  return `${base}/api/v1/evidence/${evidenceId}/content?kind=${kind}&token=${encodeURIComponent(token)}`;
}
