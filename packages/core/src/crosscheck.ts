/** Field verification: verified / cross_checked / unverified / conflict (SAD 05 §5.8). */
import { ratio } from "./fuzz.ts";
import type { Claim, RegistryInfo } from "./models.ts";
import { parseAddress } from "./normalize/address.ts";
import { legalNameNorm } from "./normalize/name.ts";
import { cleanUscc } from "./normalize/uscc.ts";
import { canonicalValues, type CanonicalValue } from "./supplier.ts";

export const VERIFIED_FIELDS = ["legal_name", "phone", "address", "uscc"] as const;
export type VerifiedField = (typeof VERIFIED_FIELDS)[number];
export type VerificationStatus = "verified" | "cross_checked" | "unverified" | "conflict";

const SINGLE_VALUE_FIELDS: ReadonlySet<string> = new Set(["legal_name", "address", "uscc"]);
const ADDRESS_MATCH_RATIO = 85;

export interface Verification {
  readonly field: VerifiedField;
  readonly status: VerificationStatus;
  readonly value: string;
  readonly sourceGroups: readonly string[];
  readonly claimIds: readonly number[];
}

export type VerificationMap = Readonly<Partial<Record<VerifiedField, Verification>>>;

function sameAddress(a: string, b: string): boolean {
  const left = parseAddress(a);
  const right = parseAddress(b);
  if (left.city !== right.city || left.district !== right.district) return false;
  return ratio(left.rest, right.rest) >= ADDRESS_MATCH_RATIO;
}

function registryValue(field: VerifiedField, registry: RegistryInfo | null): string | null {
  if (!registry?.found) return null;
  const values: Partial<Record<VerifiedField, string | null | undefined>> = {
    legal_name: registry.legalName,
    uscc: registry.uscc,
    address: registry.registeredAddress,
  };
  return values[field] ?? null;
}

function matchesRegistry(field: VerifiedField, value: string, registered: string): boolean {
  if (field === "legal_name") return value === legalNameNorm(registered);
  if (field === "uscc") return value === cleanUscc(registered);
  return sameAddress(value, registered);
}

function hasConflict(field: VerifiedField, values: readonly CanonicalValue[]): boolean {
  if (values.length < 2) return false;
  // Contradictions inside one source are not cross-source conflicts.
  if (new Set(values.flatMap((v) => v.groups)).size < 2) return false;
  if (SINGLE_VALUE_FIELDS.has(field)) {
    if (field !== "address") return true;
    const [first, ...others] = values;
    return others.some((other) => !sameAddress(first!.value, other.value));
  }
  return !values.some((v) => v.groups.length >= 2);
}

export function verifyField(field: VerifiedField, claims: readonly Claim[], registry: RegistryInfo | null): Verification | null {
  const values = canonicalValues(claims, field);
  const best = values[0];
  if (!best) return null;
  const result = (status: VerificationStatus): Verification => ({
    field, status, value: best.display, sourceGroups: best.groups, claimIds: best.claimIds,
  });
  const registered = registryValue(field, registry);
  if (registered && matchesRegistry(field, best.value, registered)) return result("verified");
  if (hasConflict(field, values)) return result("conflict");
  return result(best.groups.length >= 2 ? "cross_checked" : "unverified");
}

export function verifySupplier(claims: readonly Claim[], registry: RegistryInfo | null): VerificationMap {
  const out: Partial<Record<VerifiedField, Verification>> = {};
  for (const field of VERIFIED_FIELDS) {
    const check = verifyField(field, claims, registry);
    if (check) out[field] = check;
  }
  return out;
}
