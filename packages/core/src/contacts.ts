/**
 * Ways to reach a lead, each with who it belongs to and how far it can be trusted (Bên A, 23/10/2026).
 * A phone on an exhibition page is usually the organiser's; one on a platform page with 客服 wording is
 * the platform's; one several unrelated leads share may be anyone's. Nothing is guessed: a value keeps
 * every source it was seen on, so a doubtful owner can be checked against the quotes.
 */
import type { ContactCriterion, LeadScoringConfig } from "./config.ts";
import { groupKind, type Claim } from "./models.ts";
import { compileRuleRegex, type SupplierContext } from "./rules.ts";
import { canonicalValues } from "./supplier.ts";

export const CONTACT_KINDS = [
  "phone", "wechat", "email", "contact_person", "website", "shop", "douyin", "xiaohongshu", "address",
] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
/** `listing`: one of many numbers on a store-list or directory page, not known to be the company's. */
export type ContactOwner = "company" | "organizer" | "platform" | "shared" | "listing";
/** `verified`: registry or two independent sources agree. `self_declared`: only the lead's own pages say so. */
export type ContactProvenance = "verified" | "self_declared";
export type ContactConfidence = "high" | "medium" | "low";

export interface ContactSource {
  readonly url: string | null;
  readonly group: string;
  readonly quote: string;
  readonly collectedAt: string;
}

export interface ContactPoint {
  readonly kind: ContactKind;
  readonly value: string;
  readonly owner: ContactOwner;
  readonly provenance: ContactProvenance;
  readonly confidence: ContactConfidence;
  readonly claimIds: readonly number[];
  readonly sources: readonly ContactSource[];
}

export interface ContactOptions {
  readonly contacts: LeadScoringConfig["contacts"];
  /** Platform domains of the dedup config (1688.com, baidu.com…): never a lead's own website. */
  readonly platformDomains: readonly string[];
  /** Phone → number of distinct leads of the snapshot that carry it. */
  readonly sharedPhones: ReadonlyMap<string, number>;
}

const FIELD_OF: Readonly<Record<ContactKind, string>> = {
  phone: "phone", wechat: "wechat", email: "email", contact_person: "contact_person", website: "website",
  shop: "1688.shop_url", douyin: "douyin", xiaohongshu: "xiaohongshu", address: "address",
};
/** Pages that belong to the lead itself (its site, its 1688 shop, its social account). */
const OWN_GROUPS: ReadonlySet<string> = new Set(["site", "1688", "social"]);
const MAX_SOURCES = 5;

function hostOf(claim: Claim): string | null {
  if (claim.url) {
    try {
      return new URL(claim.url).hostname.toLowerCase();
    } catch {
      // Stored URLs come from fetched pages; an unparsable one just has no host.
    }
  }
  const [kind, rest] = [groupKind(claim.sourceGroup), claim.sourceGroup.slice(claim.sourceGroup.indexOf(":") + 1)];
  return (kind === "site" || kind === "dir") && rest ? rest.toLowerCase() : null;
}

const onHost = (host: string | null, hosts: readonly string[]) =>
  !!host && hosts.some((h) => host === h.toLowerCase() || host.endsWith(`.${h.toLowerCase()}`));

type ClaimOwner = "company" | "organizer" | "platform";

/** 400/800 numbers are service lines; on a marketplace they belong to the marketplace. */
const SERVICE_NUMBER = /^\+86[48]00/u;

function claimOwner(claim: Claim, options: ContactOptions): ClaimOwner {
  const { contacts } = options;
  const host = hostOf(claim);
  if (onHost(host, contacts.organizer_hosts) || compileRuleRegex(contacts.organizer_terms).test(claim.quote)) return "organizer";
  const platforms = [...contacts.platform_hosts, ...options.platformDomains];
  const service = claim.field === "phone" && SERVICE_NUMBER.test(claim.normValue ?? claim.rawValue);
  if (onHost(host, platforms) && (service || compileRuleRegex(contacts.platform_terms).test(claim.quote))) return "platform";
  return "company";
}

/** 13000000000, 13666666666: filler numbers of templates and directories, never a real line. */
export function isPlaceholderPhone(phone: string): boolean {
  const subscriber = phone.replace(/\D/g, "").replace(/^86/, "");
  return /(\d)\1{6,}/.test(subscriber) || /0{6,}\d?$/.test(subscriber);
}

function ownerOf(kind: ContactKind, value: string, claims: readonly Claim[], options: ContactOptions): ContactOwner {
  if (claims.some((c) => groupKind(c.sourceGroup) === "registry")) return "company";
  const owners = claims.map((c) => ({ kind: groupKind(c.sourceGroup), owner: claimOwner(c, options) }));
  if (owners.some((o) => o.owner === "company" && OWN_GROUPS.has(o.kind))) return "company";
  if (kind === "phone" && (options.sharedPhones.get(value) ?? 0) > 1) return "shared";
  if (owners.some((o) => o.owner === "organizer")) return "organizer";
  if (owners.some((o) => o.owner === "platform")) return "platform";
  return "company";
}

function confidenceOf(owner: ContactOwner, provenance: ContactProvenance): ContactConfidence {
  if (owner !== "company") return "low";
  return provenance === "verified" ? "high" : "medium";
}

function sourcesOf(claims: readonly Claim[]): ContactSource[] {
  return [...claims]
    .sort((a, b) => a.id - b.id)
    .slice(0, MAX_SOURCES)
    .map((c) => ({ url: c.url ?? null, group: c.sourceGroup, quote: c.quote, collectedAt: c.collectedAt }));
}

function pointsOf(kind: ContactKind, ctx: SupplierContext, options: ContactOptions): ContactPoint[] {
  const field = FIELD_OF[kind];
  const byId = new Map(ctx.claims.filter((c) => c.field === field).map((c) => [c.id, c]));
  const values = canonicalValues(ctx.claims, field)
    .filter((v) => kind !== "website" || !onHost(v.value, options.platformDomains))
    .filter((v) => kind !== "phone" || !isPlaceholderPhone(v.value));
  const listing = kind === "phone" && values.length > options.contacts.max_phones;
  return values
    .map((v) => {
      const claims = v.claimIds.map((id) => byId.get(id)!);
      const registered = claims.some((c) => groupKind(c.sourceGroup) === "registry");
      const owner = listing && !registered ? "listing" : ownerOf(kind, v.value, claims, options);
      const provenance: ContactProvenance = registered || v.groups.length >= 2 ? "verified" : "self_declared";
      return { kind, value: v.display, owner, provenance, confidence: confidenceOf(owner, provenance), claimIds: v.claimIds, sources: sourcesOf(claims) };
    });
}

const CONFIDENCE_ORDER: Readonly<Record<ContactConfidence, number>> = { high: 0, medium: 1, low: 2 };

/** Every contact point of the lead: by kind, most trustworthy first. */
export function contactPoints(ctx: SupplierContext, options: ContactOptions): ContactPoint[] {
  return CONTACT_KINDS.flatMap((kind) =>
    pointsOf(kind, ctx, options).sort((a, b) => CONFIDENCE_ORDER[a.confidence] - CONFIDENCE_ORDER[b.confidence]),
  );
}

/** Which contact criteria the points satisfy; only channels of the company itself count as reaching it. */
export function contactCriteriaMet(points: readonly ContactPoint[]): ReadonlyMap<ContactCriterion, readonly ContactPoint[]> {
  const own = (kinds: readonly ContactKind[]) => points.filter((p) => kinds.includes(p.kind) && p.owner === "company");
  const met = new Map<ContactCriterion, readonly ContactPoint[]>([
    ["own_phone", own(["phone"])],
    ["wechat", own(["wechat"])],
    ["contact_person", own(["contact_person"])],
    ["email", own(["email"])],
    ["website_or_shop", own(["website", "shop", "douyin", "xiaohongshu"])],
    ["address", own(["address"])],
  ]);
  return new Map([...met].filter(([, found]) => found.length > 0));
}

/** Phone → number of leads carrying it, over all identified clusters of a snapshot. */
export function sharedPhoneIndex(clusters: readonly (readonly Claim[])[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const claims of clusters) {
    for (const phone of new Set(claims.filter((c) => c.field === "phone").map((c) => c.normValue ?? c.rawValue))) {
      counts.set(phone, (counts.get(phone) ?? 0) + 1);
    }
  }
  return counts;
}
