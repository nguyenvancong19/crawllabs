/**
 * Declarative rule DSL shared by classification and risk flags (SAD 05 §5.7, §5.9).
 *
 * A rule's `when` is a single-key object `{operator: argument}`. Only operators registered here
 * exist; unknown ones fail validation. Nothing is ever evaluated as code. An operator returns a
 * `Match` (the basis: a claim id and/or computed facts) or null. Regexes come from
 * operator-editable config, so they run on RE2 (linear time, no ReDoS).
 */
import { RE2 } from "re2-wasm";

import type { City, Condition, KeywordsConfig, RunTargets } from "./config.ts";
import type { VerificationMap, VerifiedField } from "./crosscheck.ts";
import { claimValue, daysBetween, groupKind, type Claim, type IsoDate, type RegistryInfo } from "./models.ts";
import { parseAddress } from "./normalize/address.ts";
import { normalizePhone } from "./normalize/phone.ts";
import { checkRegion, checkRegionCode, type RegionCheck } from "./normalize/regions.ts";
import { isValidUscc, usccRegion6 } from "./normalize/uscc.ts";
import type { SupplierRecord } from "./supplier.ts";
import { requireTargetCity } from "./target-city.ts";

export interface Match {
  readonly claimId: number | null;
  readonly computed: Readonly<Record<string, unknown>>;
}

const match = (claimId: number | null, computed: Record<string, unknown> = {}): Match => ({ claimId, computed });

/** Thrown when a rule needs a fact that is only known later (e.g. shortlist membership). */
export class DeferredRuleError extends Error {}

export interface SupplierContext {
  readonly claims: readonly Claim[];
  readonly record: SupplierRecord;
  readonly verification: VerificationMap;
  readonly registry: RegistryInfo | null;
  readonly targets: RunTargets;
  readonly keywords: KeywordsConfig;
  readonly today: IsoDate;
  readonly inShortlist?: boolean | null;
  /** Business-model tags (classify `tags`), known once tagging ran. */
  readonly tags?: readonly string[];
}

export function cityOf(ctx: SupplierContext): City {
  return requireTargetCity(ctx.keywords, ctx.targets.cityKey);
}

/**
 * Where the supplier is relative to the target area, from every placeable fact: addresses, the USCC
 * region and fixed-line area codes. One fact inside wins (a Guangzhou office of a Shenzhen company);
 * `outside` needs at least one fact elsewhere and none inside.
 */
export function regionStatus(ctx: SupplierContext): RegionCheck {
  const city = cityOf(ctx);
  const target = city.region_code;
  const areaCodes = new Set(city.area_codes);
  const verdicts: RegionCheck[] = [];
  if (target) {
    for (const claim of claimsOf(ctx, "address")) verdicts.push(checkRegion(claimValue(claim), target));
    for (const claim of claimsOf(ctx, "uscc")) {
      const region = usccRegion6(claimValue(claim));
      if (region) verdicts.push(checkRegionCode(region, target));
    }
  }
  if (areaCodes.size > 0) {
    for (const claim of claimsOf(ctx, "phone")) {
      const info = normalizePhone(claimValue(claim));
      if (info?.kind === "fixed" && info.areaCode) verdicts.push(areaCodes.has(info.areaCode) ? "match" : "outside");
    }
  }
  if (verdicts.includes("match")) return "match";
  return verdicts.includes("outside") ? "outside" : "unknown";
}

export function claimsOf(ctx: SupplierContext, field: string): Claim[] {
  return ctx.claims.filter((c) => c.field === field);
}

const YEAR = /(19[5-9]\d|20\d{2})/;
const REGEX_CACHE_SIZE = 256;
/** LRU of compiled patterns (Map keeps insertion order; a hit is moved to the end). */
const regexCache = new Map<string, RE2>();

export function compileRuleRegex(pattern: string): RE2 {
  const cached = regexCache.get(pattern);
  if (cached) {
    regexCache.delete(pattern);
    regexCache.set(pattern, cached);
    return cached;
  }
  let compiled: RE2;
  try {
    compiled = new RE2(pattern, "u");
  } catch (error) {
    throw new Error(`Invalid rule regex ${JSON.stringify(pattern)}: ${(error as Error).message}`, { cause: error });
  }
  regexCache.set(pattern, compiled);
  if (regexCache.size > REGEX_CACHE_SIZE) regexCache.delete(regexCache.keys().next().value!);
  return compiled;
}

function search(pattern: string, ctx: SupplierContext, fields?: readonly string[]): Match | null {
  const regex = compileRuleRegex(pattern);
  const hit = ctx.claims.find(
    (c) => (!fields || fields.includes(c.field)) && (regex.test(c.rawValue) || regex.test(c.quote)),
  );
  return hit ? match(hit.id) : null;
}

export function ageYears(ctx: SupplierContext): { years: number; basis: Match } | null {
  const founded = ctx.registry?.foundedDate;
  const years = (from: IsoDate) => daysBetween(from, ctx.today) / 365.25;
  // An unparseable registry date counts as unknown rather than poisoning scores with NaN.
  if (founded && Number.isFinite(years(founded))) return { years: years(founded), basis: match(null, { founded_date: founded }) };
  for (const claim of claimsOf(ctx, "founded")) {
    const year = YEAR.exec(claim.rawValue)?.[1];
    // Only the year is known: assume mid-year so the error is at most ±6 months.
    if (year) return { years: years(`${year}-07-01`), basis: match(claim.id) };
  }
  return null;
}

/** Distinct configured brands (any brand of the keywords config, not only the run's targets). */
export function brandKeysOf(ctx: SupplierContext): string[] {
  return [...new Set(claimsOf(ctx, "brands").map(claimValue).filter((key) => key in ctx.keywords.brands))].sort();
}

/** First number in a claim value ("5年" → 5). */
function numberIn(text: string): number | null {
  const found = /\d+(?:\.\d+)?/.exec(text);
  return found ? Number(found[0]) : null;
}

function targetBrandClaims(ctx: SupplierContext, premiumOnly = false): Claim[] {
  const wanted = new Set(ctx.targets.brandKeys.filter((key) => !premiumOnly || ctx.keywords.brands[key]?.premium));
  return claimsOf(ctx, "brands").filter((c) => wanted.has(claimValue(c)));
}

/** Chinese names of the run's target brands and their owner groups (two characters or more). */
function targetBrandNames(ctx: SupplierContext): string[] {
  return ctx.targets.brandKeys.flatMap((key) => {
    const brand = ctx.keywords.brands[key];
    return brand ? [brand.name_cn, ...brand.aliases, ...brand.owner_names].filter((name) => /\p{Script=Han}{2,}/u.test(name)) : [];
  });
}

/** A registered company (not a shop) whose name carries the brand and no reseller wording. */
const OWNER_NAME = /(?:有限公司|有限责任公司|股份有限公司|集团)$/u;
const RESELLER_WORDING = /批发|代理|经销|专卖|专营|分销|商行|店|供应链/u;

function officialDomains(ctx: SupplierContext): string[] {
  return ctx.targets.brandKeys.flatMap((key) => ctx.keywords.brands[key]?.official_domains ?? []);
}

function onDomain(host: string, domains: readonly string[]): boolean {
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function cityNames(city: City): Set<string> {
  return new Set([city.name_cn, ...city.aliases].map((name) => name.replace(/市$/, "")));
}

type Args = Record<string, unknown>;
type Operator = (arg: unknown, ctx: SupplierContext) => Match | null;

const args = (arg: unknown): Args => arg as Args;
const str = (value: unknown): string => String(value);

const operators: Readonly<Record<string, Operator>> = {
  claim_in: (arg, ctx) => {
    const { field, values } = args(arg);
    const hit = claimsOf(ctx, str(field)).find((c) => (values as unknown[]).includes(claimValue(c)));
    return hit ? match(hit.id) : null;
  },
  claim_matches: (arg, ctx) => search(str(args(arg).regex), ctx, [str(args(arg).field)]),
  has_claim: (arg, ctx) => {
    const found = claimsOf(ctx, str(arg));
    return found[0] ? match(found[0].id) : null;
  },
  has_target_brand: (arg, ctx) => {
    const found = targetBrandClaims(ctx);
    if ((found.length > 0) !== arg) return null;
    return found[0] ? match(found[0].id) : match(null, { target_brand: false });
  },
  text_matches: (arg, ctx) => search(str(arg), ctx),
  any_claim_or_text_matches: (arg, ctx) => search(str(arg), ctx),
  registry_in: (arg, ctx) => {
    const { field, values } = args(arg);
    const value = ctx.registry ? (ctx.registry as unknown as Args)[camel(str(field))] : undefined;
    return (values as unknown[]).includes(value) ? match(null, { [`registry.${str(field)}`]: value }) : null;
  },
  uscc_checksum_invalid: (arg, ctx) => {
    const claims = claimsOf(ctx, "uscc");
    const bad = claims.filter((c) => !isValidUscc(claimValue(c)));
    if (arg) return bad[0] ? match(bad[0].id) : null;
    return claims[0] && bad.length === 0 ? match(claims[0].id) : null;
  },
  registry_found: (arg, ctx) =>
    ctx.registry && ctx.registry.found === arg ? match(null, { "registry.found": ctx.registry.found }) : null,
  authorization_claim_for_premium_brand: (arg, ctx) =>
    targetBrandClaims(ctx, true).length > 0
      ? search(str(args(arg).regex), ctx, ["authorization_claims", "self_described_type"])
      : null,
  age_years_gte: (arg, ctx) => {
    const known = ageYears(ctx);
    if (!known || known.years < Number(arg)) return null;
    return match(known.basis.claimId, { ...known.basis.computed, age_years: Math.round(known.years * 100) / 100 });
  },
  /** At least n distinct configured brands are named (a multi-brand portfolio). */
  brand_count_gte: (arg, ctx) => {
    const keys = brandKeysOf(ctx);
    return keys.length >= Number(arg) ? match(null, { brand_count: keys.length, brands: keys }) : null;
  },
  /** A numeric claim at least `value` (1688.chengxintong_years ≥ 3). */
  claim_number_gte: (arg, ctx) => {
    const { field, value } = args(arg);
    const hit = claimsOf(ctx, str(field)).find((c) => (numberIn(claimValue(c)) ?? -Infinity) >= Number(value));
    return hit ? match(hit.id) : null;
  },
  source_group_kind_in: (arg, ctx) => {
    const kinds = arg as unknown[];
    const hit = ctx.claims.find((c) => kinds.includes(groupKind(c.sourceGroup)));
    return hit ? match(hit.id, { source_group: hit.sourceGroup }) : null;
  },
  /** Needs the lead's business tags; false before tagging ran (tag rules cannot use it). */
  tags_any: (arg, ctx) => {
    const hit = (ctx.tags ?? []).find((tag) => (arg as unknown[]).includes(tag));
    return hit ? match(null, { tag: hit }) : null;
  },
  age_years_lt: (arg, ctx) => {
    const known = ageYears(ctx);
    if (!known || known.years >= Number(arg)) return null;
    return match(known.basis.claimId, { ...known.basis.computed, age_years: Math.round(known.years * 100) / 100 });
  },
  registry_scope_not_matches: (arg, ctx) => {
    const scope = ctx.registry?.businessScope;
    if (!scope || compileRuleRegex(str(arg)).test(scope)) return null;
    return match(null, { "registry.business_scope": scope });
  },
  verification_is: (arg, ctx) => {
    const { field, status } = args(arg);
    const check = ctx.verification[str(field) as VerifiedField];
    if (!check || check.status !== status) return null;
    return match(check.claimIds[0] ?? null, { [str(field)]: check.status });
  },
  all_groups_kind: (arg, ctx) => {
    const kinds = new Set(ctx.claims.map((c) => groupKind(c.sourceGroup)));
    return kinds.size === 1 && kinds.has(str(arg)) ? match(null, { group_kinds: [...kinds] }) : null;
  },
  all_core_fields_status: (arg, ctx) => {
    const core = (["legal_name", "phone", "address"] as const).flatMap((f) => (ctx.verification[f] ? [ctx.verification[f]] : []));
    if (core.length === 0 || core.some((check) => check.status !== arg)) return null;
    return match(null, Object.fromEntries(core.map((check) => [check.field, check.status])));
  },
  phone_area_mismatch: (arg, ctx) => {
    const allowed = new Set(cityOf(ctx).area_codes);
    for (const claim of claimsOf(ctx, "phone")) {
      const info = normalizePhone(claimValue(claim));
      if (allowed.size && info?.kind === "fixed" && info.areaCode && !allowed.has(info.areaCode)) {
        return arg ? match(claim.id, { area_code: info.areaCode }) : null;
      }
    }
    return null;
  },
  uscc_region_mismatch: (arg, ctx) => {
    const city = cityOf(ctx);
    for (const claim of claimsOf(ctx, "uscc")) {
      const region = usccRegion6(claimValue(claim));
      if (!region) continue;
      const outside = city.region_code ? checkRegionCode(region, city.region_code) === "outside" : !!city.admin_prefix && !region.startsWith(city.admin_prefix);
      if (outside) return arg ? match(claim.id, { region6: region }) : null;
    }
    return null;
  },
  /** Addresses placed by the region catalog: none inside the target area and at least one outside it. */
  address_region_mismatch: (arg, ctx) => {
    const target = cityOf(ctx).region_code;
    if (!target) return null;
    const checked = claimsOf(ctx, "address").map((claim) => ({ claim, status: checkRegion(claimValue(claim), target) }));
    if (checked.some((c) => c.status === "match")) return null;
    const outside = checked.find((c) => c.status === "outside");
    return outside && arg ? match(outside.claim.id, { address_region: "outside" }) : null;
  },
  address_city_mismatch: (arg, ctx) => {
    const names = cityNames(cityOf(ctx));
    for (const claim of claimsOf(ctx, "address")) {
      const city = parseAddress(claimValue(claim)).city;
      if (city && !names.has(city)) return arg ? match(claim.id, { city }) : null;
    }
    return null;
  },
  /** 雅诗兰黛(上海)商贸有限公司, 广州珂拉琪化妆品有限公司: the brand's own company, not an intermediary. */
  name_contains_target_brand: (arg, ctx) => {
    const names = targetBrandNames(ctx);
    const hit = claimsOf(ctx, "legal_name").concat(claimsOf(ctx, "company_name")).find((claim) => {
      const value = claimValue(claim).normalize("NFKC");
      return OWNER_NAME.test(value) && !RESELLER_WORDING.test(value) && names.some((name) => value.includes(name));
    });
    if (!!hit !== arg) return null;
    return hit ? match(hit.id) : match(null, { name_contains_target_brand: false });
  },
  /** Named exactly like a configured brand (优色林, 珂拉琪, Eucerin): the brand's own page or store, not a supplier. */
  name_is_brand: (arg, ctx) => {
    const key = (name: string) => name.normalize("NFKC").toLowerCase().replace(/[\s·・.'’]/gu, "");
    const brands = new Set(Object.values(ctx.keywords.brands).flatMap((b) => [b.name_cn, b.name_en, ...b.aliases]).map(key).filter(Boolean));
    const hit = claimsOf(ctx, "company_name").concat(claimsOf(ctx, "legal_name")).find((claim) => brands.has(key(claimValue(claim))));
    if (!!hit !== arg) return null;
    return hit ? match(hit.id) : match(null, { name_is_brand: false });
  },
  /** Facts taken from the brand's own website (keywords.brands.*.official_domains). */
  official_brand_site: (arg, ctx) => {
    const domains = officialDomains(ctx);
    const hit = domains.length === 0 ? undefined : ctx.claims.find((claim) => {
      const site = claim.sourceGroup.startsWith("site:") ? claim.sourceGroup.slice(5) : claim.field === "website" ? claimValue(claim) : "";
      return !!site && onDomain(site.toLowerCase(), domains);
    });
    if (!!hit !== arg) return null;
    return hit ? match(hit.id) : match(null, { official_brand_site: false });
  },
  in_shortlist: (arg, ctx) => {
    if (ctx.inShortlist === undefined || ctx.inShortlist === null) throw new DeferredRuleError();
    return ctx.inShortlist === arg ? match(null, { in_shortlist: ctx.inShortlist }) : null;
  },
  registry_entry_missing: (arg, ctx) => ((ctx.registry === null) === arg ? match(null, { registry_entry: null }) : null),
  all: (arg, ctx) => {
    const results = (arg as Condition[]).map((child) => evaluate(child, ctx));
    if (!results.every(Boolean)) return null;
    const basis = results.find((m) => m?.claimId !== null) ?? results[0];
    return match(basis?.claimId ?? null, { all: results.length });
  },
  any: (arg, ctx) => {
    for (const child of arg as Condition[]) {
      const result = evaluate(child, ctx);
      if (result) return result;
    }
    return null;
  },
  not: (arg, ctx) => (evaluate(arg as Condition, ctx) ? null : match(null, { not: Object.keys(arg as Condition)[0] })),
};

/** Registry facts use the YAML field names (snake_case); RegistryInfo is camelCase. */
function camel(field: string): string {
  return field.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

const REGEX_ARGS: Readonly<Record<string, string | null>> = {
  text_matches: null,
  any_claim_or_text_matches: null,
  registry_scope_not_matches: null,
  claim_matches: "regex",
  authorization_claim_for_premium_brand: "regex",
};
const COMBINATORS = new Set(["all", "any"]);

function single(condition: Condition): [string, unknown] {
  const entries = Object.entries(condition);
  if (entries.length !== 1) throw new Error(`Condition must have exactly one operator: ${JSON.stringify(Object.keys(condition))}`);
  return entries[0]!;
}

export function evaluate(condition: Condition, ctx: SupplierContext): Match | null {
  const [name, arg] = single(condition);
  // Own keys only: `constructor`/`__proto__` must not resolve to Object.prototype members.
  if (!Object.hasOwn(operators, name)) throw new Error(`Unknown rule operator: ${JSON.stringify(name)}`);
  return operators[name]!(arg, ctx);
}

/** Fail fast (at config-save time) on unknown operators, bad regexes or malformed combinators. */
export function validateCondition(condition: Condition): void {
  const [name, arg] = single(condition);
  if (!Object.hasOwn(operators, name)) throw new Error(`Unknown rule operator: ${JSON.stringify(name)}`);
  if (Object.hasOwn(REGEX_ARGS, name)) {
    const key = REGEX_ARGS[name];
    compileRuleRegex(str(key ? args(arg)[key] : arg));
  }
  if (COMBINATORS.has(name)) (arg as Condition[]).forEach(validateCondition);
  if (name === "not") validateCondition(arg as Condition);
}

export function references(condition: Condition, operator: string): boolean {
  const [name, arg] = single(condition);
  if (name === operator) return true;
  if (COMBINATORS.has(name)) return (arg as Condition[]).some((child) => references(child, operator));
  return name === "not" && references(arg as Condition, operator);
}
