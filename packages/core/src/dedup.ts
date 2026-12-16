/**
 * Supplier de-duplication with union-find (SAD 05 §5.5).
 *
 * Nodes are mentions (claims from one origin of one entity). Strong edges: same valid USCC, same
 * phone (unless shared/blocklisted), same own website domain, same full legal name (with its legal
 * form, e.g. 卓伊斯(广州)国际贸易有限公司 — registration makes those unique within a region). Weak edge: similar core name in the
 * same city/district with a similar street address. A union that would put two different valid
 * USCCs in one cluster is refused and both sides are flagged `dedupConflict`. Edges are processed
 * in a fixed sorted order, so the result never depends on input order.
 */
import { canonicalSupplierUrl } from "./apify.ts";
import type { DedupConfig } from "./config.ts";
import { tokenSetRatio, ratio } from "./fuzz.ts";
import { claimValue, type Claim } from "./models.ts";
import { parseAddress, type AddressParts } from "./normalize/address.ts";
import { legalNameNorm, nameCore } from "./normalize/name.ts";
import { registrableDomain } from "./normalize/url.ts";
import { cleanUscc, isValidUscc } from "./normalize/uscc.ts";

const NAME_FIELDS = new Set(["legal_name", "company_name"]);
/** A registered company name ends with its legal form; shorter names (brands, shops) are not unique. */
const LEGAL_FORM = /(?:股份有限公司|有限责任公司|有限公司|分公司)\s*$/u;
const LEGAL_NAME_EDGE = 3;

export interface Mention {
  readonly key: string;
  readonly claims: readonly Claim[];
  readonly usccs: ReadonlySet<string>;
  readonly phones: ReadonlySet<string>;
  readonly supplierUrls: ReadonlySet<string>;
  readonly domains: ReadonlySet<string>;
  readonly nameCores: ReadonlySet<string>;
  /** Normalised full legal names (only names with a legal form such as 有限公司). */
  readonly legalNames: ReadonlySet<string>;
  readonly addresses: readonly AddressParts[];
}

export interface Cluster {
  readonly mentionKeys: readonly string[];
  readonly claims: readonly Claim[];
  readonly usccs: readonly string[];
  readonly dedupConflict: boolean;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function domainOf(value: string): string | null {
  const host = value.includes("://") ? URL.parse(value)?.hostname : value.split("/", 1)[0];
  return host ? registrableDomain(host) : null;
}

function ownDomains(key: string, claims: readonly Claim[], platform: ReadonlySet<string>): Set<string> {
  const found = claims.filter((c) => c.field === "website").map((c) => domainOf(claimValue(c)));
  if (key.startsWith("site:")) found.push(registrableDomain(key.slice("site:".length)));
  return new Set(found.filter((d): d is string => !!d && !platform.has(d)));
}

export function buildMentions(claims: readonly Claim[], cfg: DedupConfig): Mention[] {
  const byKey = new Map<string, Claim[]>();
  for (const claim of claims) byKey.set(claim.mentionKey, [...(byKey.get(claim.mentionKey) ?? []), claim]);
  const platform = new Set(cfg.platform_domains);
  return [...byKey.keys()].sort(compare).map((key) => {
    const group = [...(byKey.get(key) ?? [])].sort((a, b) => a.id - b.id);
    const valuesOf = (field: string) => group.filter((c) => c.field === field).map(claimValue);
    return {
      key,
      claims: group,
      usccs: new Set(valuesOf("uscc").filter(isValidUscc).map(cleanUscc)),
      phones: new Set(valuesOf("phone")),
      supplierUrls: new Set([...valuesOf("supplier_url"), ...valuesOf("1688.shop_url")].map(canonicalSupplierUrl).filter((u): u is string => u !== null)),
      domains: ownDomains(key, group, platform),
      nameCores: new Set(group.filter((c) => NAME_FIELDS.has(c.field)).map((c) => nameCore(claimValue(c))).filter(Boolean)),
      legalNames: new Set(
        group.filter((c) => NAME_FIELDS.has(c.field) && LEGAL_FORM.test(claimValue(c))).map((c) => legalNameNorm(claimValue(c))),
      ),
      addresses: valuesOf("address").map(parseAddress),
    };
  });
}

class UnionFind {
  private readonly parent = new Map<string, string>();
  readonly usccs = new Map<string, Set<string>>();
  readonly conflict = new Set<string>();

  constructor(mentions: readonly Mention[]) {
    for (const m of mentions) {
      this.parent.set(m.key, m.key);
      this.usccs.set(m.key, new Set(m.usccs));
    }
  }

  find(key: string): string {
    let root = key;
    while (this.parent.get(root) !== root) root = this.parent.get(root) ?? root;
    let node = key;
    while (node !== root) {
      const next = this.parent.get(node) ?? root;
      this.parent.set(node, root);
      node = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    const [rootA, rootB] = [this.find(a), this.find(b)].sort(compare) as [string, string];
    if (rootA === rootB) return;
    const merged = new Set([...(this.usccs.get(rootA) ?? []), ...(this.usccs.get(rootB) ?? [])]);
    if (merged.size > 1) {
      this.conflict.add(rootA).add(rootB);
      return;
    }
    this.parent.set(rootB, rootA);
    this.usccs.set(rootA, merged);
    this.usccs.delete(rootB);
    if (this.conflict.has(rootB)) this.conflict.add(rootA);
  }
}

type Edge = readonly [kind: number, value: string, a: string, b: string];

function compareEdges(x: Edge, y: Edge): number {
  return x[0] - y[0] || compare(x[1], y[1]) || compare(x[2], y[2]) || compare(x[3], y[3]);
}

function strongEdges(mentions: readonly Mention[], cfg: DedupConfig): Edge[] {
  const blocked = new Set(cfg.shared_phone_blocklist);
  const index = new Map<string, { kind: number; value: string; members: string[] }>();
  const add = (kind: number, value: string, key: string) => {
    const id = `${kind}\u0000${value}`;
    const entry = index.get(id) ?? { kind, value, members: [] };
    entry.members.push(key);
    index.set(id, entry);
  };
  for (const m of mentions) {
    m.supplierUrls.forEach((v) => add(-1, v, m.key));
    m.usccs.forEach((v) => add(0, v, m.key));
    m.phones.forEach((v) => !blocked.has(v) && add(1, v, m.key));
    m.domains.forEach((v) => add(2, v, m.key));
    m.legalNames.forEach((v) => add(LEGAL_NAME_EDGE, v, m.key));
  }
  const byKey = new Map(mentions.map((m) => [m.key, m]));
  const edges: Edge[] = [];
  for (const { kind, value, members } of index.values()) {
    if (kind === 1 && members.length > cfg.max_entities_per_phone) continue;
    const ordered = [...members].sort(compare);
    for (let i = 1; i < ordered.length; i++) {
      if (kind !== LEGAL_NAME_EDGE) {
        edges.push([kind, value, ordered[i - 1]!, ordered[i]!]);
        continue;
      }
      // Same legal name but addresses in two different cities: possibly two companies, keep apart.
      const other = ordered.slice(0, i).find((key) => sameCityOrUnknown(byKey.get(key)!, byKey.get(ordered[i]!)!));
      if (other) edges.push([kind, value, other, ordered[i]!]);
    }
  }
  return edges.sort(compareEdges);
}

function citiesOf(mention: Mention): Set<string> {
  return new Set(mention.addresses.map((a) => a.city).filter((city): city is string => !!city));
}

function sameCityOrUnknown(a: Mention, b: Mention): boolean {
  const [x, y] = [citiesOf(a), citiesOf(b)];
  return x.size === 0 || y.size === 0 || [...x].some((city) => y.has(city));
}

function samePlace(a: AddressParts, b: AddressParts, threshold: number): boolean {
  // Same city and same district (both may be unknown); a city is always required.
  if (!a.city || a.city !== b.city || a.district !== b.district) return false;
  return ratio(a.rest, b.rest) >= threshold;
}

function weaklyLinked(a: Mention, b: Mention, cfg: DedupConfig): boolean {
  const namesMatch = [...a.nameCores].some((x) => [...b.nameCores].some((y) => tokenSetRatio(x, y) >= cfg.name_ratio));
  return namesMatch && a.addresses.some((x) => b.addresses.some((y) => samePlace(x, y, cfg.address_ratio)));
}

export function clusterMentions(claims: readonly Claim[], cfg: DedupConfig): Cluster[] {
  const mentions = buildMentions(claims, cfg);
  const uf = new UnionFind(mentions);
  for (const [, , a, b] of strongEdges(mentions, cfg)) uf.union(a, b);
  for (let i = 0; i < mentions.length; i++) {
    for (let j = i + 1; j < mentions.length; j++) {
      if (weaklyLinked(mentions[i]!, mentions[j]!, cfg)) uf.union(mentions[i]!.key, mentions[j]!.key);
    }
  }
  const members = new Map<string, Mention[]>();
  for (const m of mentions) {
    const root = uf.find(m.key);
    members.set(root, [...(members.get(root) ?? []), m]);
  }
  return [...members.entries()]
    .map(([root, group]) => ({
      mentionKeys: group.map((m) => m.key),
      claims: group.flatMap((m) => m.claims).sort((a, b) => a.id - b.id),
      usccs: [...(uf.usccs.get(root) ?? [])].sort(compare),
      dedupConflict: uf.conflict.has(root),
    }))
    .sort((a, b) => compare(a.mentionKeys.join("\u0001"), b.mentionKeys.join("\u0001")));
}
