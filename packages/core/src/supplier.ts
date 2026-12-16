/** Cluster → supplier view: canonical values, stable key, "new" flag (SAD 05 §5.5–5.6). */
import { createHash } from "node:crypto";

import type { DedupConfig } from "./config.ts";
import type { Cluster } from "./dedup.ts";
import { ratio } from "./fuzz.ts";
import { claimValue, groupRank, type Claim, type ReferenceItem } from "./models.ts";
import { addressKey, parseAddress } from "./normalize/address.ts";
import { legalNameNorm, nameCore } from "./normalize/name.ts";
import { squash } from "./normalize/text.ts";
import { registrableDomain } from "./normalize/url.ts";
import { cleanUscc, isValidUscc } from "./normalize/uscc.ts";

export const MULTI_VALUE_FIELDS: ReadonlySet<string> = new Set([
  "1688.product_url", "phone", "wechat", "email", "brands", "website", "wholesale_signals", "price_info", "scale_signals",
  "trade_signals", "authorization_claims", "products", "product_variants",
]);

export interface CanonicalValue {
  /** Comparison form (groups equal values); for addresses "province|city|district|rest". */
  readonly value: string;
  /** What people read: the most frequent original text of the group (addresses and company names). */
  readonly display: string;
  readonly groups: readonly string[];
  readonly claimIds: readonly number[];
}

export type SupplierRecord = Readonly<Record<string, unknown>>;

/** Normalised form used to decide whether two claims carry the same value. */
export function comparable(field: string, value: string): string {
  if (field === "legal_name" || field === "company_name") return legalNameNorm(value);
  if (field === "address") return addressKey(parseAddress(value));
  if (field === "uscc") return cleanUscc(value);
  if (field === "website") {
    const host = value.split("://").at(-1)?.split("/", 1)[0] ?? value;
    return registrableDomain(host) ?? value;
  }
  return value;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Fields whose comparison form is not readable: show the text as found instead. */
const DISPLAY_ORIGINAL: ReadonlySet<string> = new Set(["address", "legal_name", "company_name"]);

/** Most frequent original text; ties go to the longest (most complete), then alphabetical order. */
function mostCommonOriginal(members: readonly Claim[]): string {
  const counts = new Map<string, number>();
  for (const claim of members) {
    const text = squash(claim.rawValue);
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return [...counts].sort(([a, x], [b, y]) => y - x || b.length - a.length || compare(a, b))[0]![0];
}

/** Distinct values of `field`, best first: most source groups, then group priority, then text. */
export function canonicalValues(claims: readonly Claim[], field: string): CanonicalValue[] {
  const buckets = new Map<string, Claim[]>();
  for (const claim of claims) {
    if (claim.field !== field) continue;
    const key = comparable(field, claimValue(claim));
    buckets.set(key, [...(buckets.get(key) ?? []), claim]);
  }
  const values = [...buckets.entries()].map(([value, members]) => ({
    value,
    display: DISPLAY_ORIGINAL.has(field) ? mostCommonOriginal(members) : value,
    groups: [...new Set(members.map((c) => c.sourceGroup))].sort(compare),
    claimIds: members.map((c) => c.id).sort((a, b) => a - b),
  }));
  const bestRank = (v: CanonicalValue) => Math.min(...v.groups.map(groupRank));
  return values.sort((a, b) => b.groups.length - a.groups.length || bestRank(a) - bestRank(b) || compare(a.value, b.value));
}

export function canonicalRecord(claims: readonly Claim[]): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const field of [...new Set(claims.map((c) => c.field))].sort(compare)) {
    const values = canonicalValues(claims, field);
    const value = MULTI_VALUE_FIELDS.has(field) ? values.map((v) => v.display) : values[0]?.display;
    const dot = field.indexOf(".");
    if (dot === -1) {
      record[field] = value;
    } else {
      const section = (record[field.slice(0, dot)] ?? {}) as Record<string, unknown>;
      record[field.slice(0, dot)] = { ...section, [field.slice(dot + 1)]: value };
    }
  }
  record.name ??= record.company_name ?? record.legal_name;
  return record;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export function candidateKeys(cluster: Cluster, record: SupplierRecord): string[] {
  const keys = cluster.usccs.map((u) => `uscc:${u}`);
  keys.push(...stringList(record.phone).sort(compare).map((p) => `phone:${p}`));
  keys.push(...stringList(record.website).sort(compare).map((d) => `domain:${d}`));
  const platform = record["1688"] as Record<string, unknown> | undefined;
  if (typeof platform?.shop_url === "string") keys.push(`shop:${platform.shop_url}`);
  const name = String(record.legal_name ?? record.name ?? "");
  const address = typeof record.address === "string" ? addressKey(parseAddress(record.address)) : "";
  const digest = createHash("sha256").update(`${nameCore(name)}|${address}`).digest("hex").slice(0, 16);
  keys.push(`nameaddr:${digest}`);
  return keys;
}

/** Stable identity: the first candidate (USCC → phone → domain → name+address). */
export function supplierKey(keys: readonly string[]): string {
  const [first] = keys;
  if (!first) throw new Error("A supplier always has at least the name+address key");
  return first;
}

/**
 * One key per cluster, unique within the snapshot: the first candidate no other cluster shares.
 * Clusters dedup kept apart can still share candidates (a shared/blocklisted phone, the same name
 * without an address); when every candidate is shared, the cluster's first mention tells it apart.
 */
export function uniqueSupplierKeys(clusters: readonly { readonly mentionKeys: readonly string[]; readonly keys: readonly string[] }[]): string[] {
  const uses = new Map<string, number>();
  for (const { keys } of clusters) for (const key of new Set(keys)) uses.set(key, (uses.get(key) ?? 0) + 1);
  return clusters.map(({ mentionKeys, keys }) => {
    const own = keys.find((key) => uses.get(key) === 1);
    if (own) return own;
    const mention = createHash("sha256").update(mentionKeys[0] ?? "").digest("hex").slice(0, 12);
    return `${supplierKey(keys)}@${mention}`;
  });
}

/** Fields that say who a supplier is (or how to reach it). */
/** A domain alone is not a supplier: news, platforms and blogs have one too. */
const IDENTITY_FIELDS: ReadonlySet<string> = new Set(["uscc", "legal_name", "company_name", "phone", "wechat", "email", "address"]);

/**
 * A cluster without any identity field only carries page signals — e.g. a news or brand site that
 * mentions a brand — and is not a supplier lead.
 */
export function hasIdentity(claims: readonly Claim[]): boolean {
  return claims.some((c) => IDENTITY_FIELDS.has(c.field) || c.field.startsWith("1688."));
}

function valuesAt(record: SupplierRecord, path: string): unknown[] {
  let current: unknown = record;
  for (const part of path.split(".")) {
    current = typeof current === "object" && current !== null ? (current as Record<string, unknown>)[part] : undefined;
  }
  return Array.isArray(current) ? current : [current];
}

function matches(item: ReferenceItem, record: SupplierRecord, cfg: DedupConfig): boolean {
  if (item.kind === "name") {
    const name = record.legal_name ?? record.name;
    return typeof name === "string" && ratio(nameCore(name), nameCore(item.normValue)) >= cfg.new_name_ratio;
  }
  if (item.kind === "uscc") return isValidUscc(item.normValue) && cleanUscc(item.normValue) === record.uscc;
  const path = { phone: "phone", domain: "website", wechat: "wechat", shop: "1688.shop_id" }[item.kind];
  return valuesAt(record, path).includes(item.normValue);
}

/** First reference-list entry this supplier matches, or null when it is new (SAD 05 §5.6). */
export function matchReference(
  record: SupplierRecord,
  items: readonly ReferenceItem[],
  cfg: DedupConfig,
): ReferenceItem | null {
  const ordered = [...items].sort((a, b) => compare(a.kind, b.kind) || compare(a.normValue, b.normValue));
  return ordered.find((item) => matches(item, record, cfg)) ?? null;
}
