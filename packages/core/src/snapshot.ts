/** Deterministic recompute: claims + config → snapshot (SAD 04 W4, 05 §5.5–5.10, NFR-01). */
import { createHash } from "node:crypto";

import { businessTags, classify, type TypeDecision } from "./classify.ts";
import {
  DEFAULT_DEDUP, isLeadScoring, type ClassifyConfig, type DedupConfig, type KeywordsConfig, type LeadScoringConfig, type PriorityGroup,
  type RiskConfig, type RunTargets, type ScoringConfig,
} from "./config.ts";
import { contactPoints, sharedPhoneIndex, type ContactPoint } from "./contacts.ts";
import { verifySupplier, type VerificationMap } from "./crosscheck.ts";
import { clusterMentions, type Cluster } from "./dedup.ts";
import type { Claim, IsoDate, LlmTypeSuggestion, ReferenceItem, RegistryInfo } from "./models.ts";
import { postShortlistFlags, preShortlistFlags, type RiskFlag } from "./risk.ts";
import type { RegionCheck } from "./normalize/regions.ts";
import { regionStatus, type SupplierContext } from "./rules.ts";
import { scoreSupplier, selectShortlist, type ScoreResult } from "./scoring.ts";
import { followUp, priorityGroup, scoreLead, selectLeadShortlist, type FollowUp } from "./scoring-lead.ts";
import { canonicalRecord, candidateKeys, hasIdentity, matchReference, uniqueSupplierKeys, type SupplierRecord } from "./supplier.ts";
import { isPlausibleAddress } from "./normalize/address-check.ts";
import { isRiskOffer } from "./risk-text.ts";

export interface PipelineConfig {
  readonly keywords: KeywordsConfig;
  readonly classify: ClassifyConfig;
  readonly risk: RiskConfig;
  readonly scoring: ScoringConfig;
  readonly dedup?: DedupConfig;
}

export interface SnapshotInputs {
  readonly claims: readonly Claim[];
  readonly targets: RunTargets;
  readonly today: IsoDate;
  readonly referenceItems?: readonly ReferenceItem[];
  /** Registry lookups keyed by any supplier candidate key. */
  readonly registryByKey?: ReadonlyMap<string, RegistryInfo>;
  readonly llmTypes?: ReadonlyMap<string, LlmTypeSuggestion>;
}

export interface SupplierResult {
  readonly supplierKey: string;
  readonly candidateKeys: readonly string[];
  readonly record: SupplierRecord;
  readonly claimIds: readonly number[];
  readonly decision: TypeDecision;
  readonly newMatch: ReferenceItem | null;
  readonly isNew: boolean;
  readonly verification: VerificationMap;
  readonly flags: readonly RiskFlag[];
  readonly score: ScoreResult;
  readonly dedupConflict: boolean;
  /** Relative to the run's target area (rules.regionStatus). */
  readonly regionStatus: RegionCheck;
  readonly shortlistRank: number | null;
  /** Lead scoring (v2) only; absent for runs pinned to the legacy scoring, so their hashes never change. */
  readonly businessTags?: readonly string[];
  readonly contacts?: readonly ContactPoint[];
  readonly priorityGroup?: PriorityGroup | null;
  readonly followUp?: FollowUp | null;
}

export interface Snapshot {
  readonly suppliers: readonly SupplierResult[];
  readonly resultSha256: string;
  /** Clusters with contact facts that never mention a target brand: not leads, never exported. */
  readonly excludedNoBrand: number;
}

function lookup<T>(table: ReadonlyMap<string, T> | undefined, keys: readonly string[]): T | null {
  for (const key of keys) {
    const value = table?.get(key);
    if (value !== undefined) return value;
  }
  return null;
}

interface Identified {
  readonly cluster: Cluster;
  readonly record: SupplierRecord;
  readonly keys: readonly string[];
  readonly mentionKeys: readonly string[];
}

/** Clusters that name or reach a supplier, with their candidate keys. */
/** A lead names one of the run's target brands somewhere (rule page signal or LLM extraction). */
function mentionsTargetBrand(claims: readonly Claim[], brandKeys: ReadonlySet<string>): boolean {
  return claims.some((c) => c.field === "brands" && brandKeys.has(c.normValue ?? c.rawValue));
}

function is1688ProductCandidate(claims: readonly Claim[]): boolean {
  return claims.some((c) => c.field === "1688.product_match" || c.field === "1688.product_status");
}

function identify(clusters: readonly Cluster[]): Identified[] {
  return clusters
    .map((cluster) => {
      const record = canonicalRecord(cluster.claims);
      return { cluster, record, keys: candidateKeys(cluster, record), mentionKeys: cluster.mentionKeys };
    });
}

interface LeadAssessment {
  readonly ctx: SupplierContext;
  readonly flags: readonly RiskFlag[];
  readonly score: ScoreResult;
  readonly lead?: Pick<SupplierResult, "businessTags" | "contacts" | "priorityGroup" | "followUp">;
}

function scoreLeadSupplier(base: SupplierContext, decision: TypeDecision, cfg: PipelineConfig, scoring: LeadScoringConfig, dedup: DedupConfig, sharedPhones: ReadonlyMap<string, number>): LeadAssessment {
  const tags = businessTags(base, cfg.classify);
  const ctx = { ...base, tags };
  const flags = preShortlistFlags(ctx, cfg.risk);
  const contacts = contactPoints(ctx, { contacts: scoring.contacts, platformDomains: dedup.platform_domains, sharedPhones });
  const score = scoreLead(ctx, flags, contacts, scoring);
  const group = priorityGroup({ decision, tags, flags, score }, scoring);
  return { ctx, flags, score, lead: { businessTags: tags, contacts, priorityGroup: group, followUp: followUp(group, flags) } };
}

function scoreLegacySupplier(ctx: SupplierContext, decision: TypeDecision, verification: VerificationMap, cfg: PipelineConfig): LeadAssessment {
  const flags = preShortlistFlags(ctx, cfg.risk);
  const scoring = cfg.scoring;
  if (isLeadScoring(scoring)) throw new Error("Lead scoring has its own path");
  return { ctx, flags, score: scoreSupplier(ctx, decision, verification, flags, scoring, cfg.classify) };
}

function assess(
  { cluster, record, keys }: Identified, key: string, inputs: SnapshotInputs, cfg: PipelineConfig, dedup: DedupConfig,
  sharedPhones: ReadonlyMap<string, number>,
) {
  const registry = lookup(inputs.registryByKey, keys);
  const verification = verifySupplier(cluster.claims, registry);
  const base: SupplierContext = {
    claims: cluster.claims, record, verification, registry, targets: inputs.targets, keywords: cfg.keywords, today: inputs.today,
  };
  // Suggestions are keyed by the supplier key they were asked for (candidates may be shared).
  const decision = classify(base, cfg.classify, inputs.llmTypes?.get(key) ?? null);
  const { ctx, flags, score, lead } = isLeadScoring(cfg.scoring)
    ? scoreLeadSupplier(base, decision, cfg, cfg.scoring, dedup, sharedPhones)
    : scoreLegacySupplier(base, decision, verification, cfg);
  const newMatch = matchReference(record, inputs.referenceItems ?? [], dedup);
  const result: SupplierResult = {
    supplierKey: key,
    candidateKeys: keys,
    record,
    claimIds: cluster.claims.map((c) => c.id),
    decision,
    newMatch,
    // Without a reference list there is nothing to be new against: never claim "Mới".
    isNew: (inputs.referenceItems?.length ?? 0) > 0 && newMatch === null,
    verification,
    flags,
    score,
    dedupConflict: cluster.dedupConflict,
    regionStatus: regionStatus(ctx),
    shortlistRank: null,
    ...lead,
  };
  return { result, ctx };
}

/** Pages set aside as news, job ads or brand sites (`page_kind`) give no supplier facts. */
function supplierClaims(claims: readonly Claim[]): readonly Claim[] {
  const gated = new Set(claims.filter((c) => c.field === "page_kind").map((c) => c.evidenceId));
  // Addresses stored before the plausibility check existed are judged again on every recompute; a
  // phone that did not normalise ("-", "1341463**", "+852+853…") is not a phone.
  return claims.filter((c) => !gated.has(c.evidenceId)
    && (c.field !== "address" || isPlausibleAddress(c.rawValue))
    && (c.field !== "phone" || c.normValue !== null)
    && (c.field !== "risk_keyword" || isRiskOffer(c.rawValue, c.quote)));
}

export function recompute(inputs: SnapshotInputs, cfg: PipelineConfig): Snapshot {
  const dedup = cfg.dedup ?? DEFAULT_DEDUP;
  const brandKeys = new Set(inputs.targets.brandKeys);
  const withIdentity = clusterMentions(supplierClaims(inputs.claims), dedup).filter((cluster) => hasIdentity(cluster.claims));
  // A 1688 product candidate (found by a brand query, brand not yet seen on the page) stays in the
  // Longlist as "unverified"; the shortlist below still requires the brand.
  const relevant = withIdentity.filter((cluster) => mentionsTargetBrand(cluster.claims, brandKeys) || is1688ProductCandidate(cluster.claims));
  const identified = identify(relevant);
  const keys = uniqueSupplierKeys(identified);
  const sharedPhones = sharedPhoneIndex(withIdentity.map((cluster) => cluster.claims));
  const assessed = identified.map((item, i) => assess(item, keys[i]!, inputs, cfg, dedup, sharedPhones));
  const is1688Candidate = ({ ctx }: typeof assessed[number]) => ctx.claims.some(c => c.field === "1688.product_match" || c.field === "1688.product_status");
  const confirmedBrand = ({ ctx }: typeof assessed[number]) => ctx.claims.some(c => c.field === "brands" && inputs.targets.brandKeys.includes(c.normValue ?? c.rawValue));
  const eligible = assessed.filter(item => !is1688Candidate(item) || (item.ctx.claims.some(c => c.field === "1688.product_match") && confirmedBrand(item) && item.result.regionStatus === "match" && inputs.targets.supplierTypes.includes(item.result.decision.label)));
  const ranks = shortlistRanks(eligible.map(({ result }) => result), cfg.scoring);
  const suppliers = assessed
    .map(({ result, ctx }) => {
      const rank = ranks.get(result.supplierKey) ?? null;
      const late = postShortlistFlags({ ...ctx, inShortlist: rank !== null }, cfg.risk);
      const record = is1688Candidate({ result, ctx }) ? { ...result.record, "1688": { ...(result.record["1688"] as Record<string, unknown> ?? {}), brand_status: confirmedBrand({ result, ctx }) ? "confirmed" : "unverified" } } : result.record;
      return { ...result, record, shortlistRank: rank, flags: [...result.flags, ...late] };
    })
    .sort((a, b) => (a.supplierKey < b.supplierKey ? -1 : a.supplierKey > b.supplierKey ? 1 : 0));
  return { suppliers, resultSha256: digest(suppliers), excludedNoBrand: withIdentity.length - relevant.length };
}

function shortlistRanks(results: readonly SupplierResult[], scoring: ScoringConfig): Map<string, number> {
  const common = (r: SupplierResult) => ({ supplierKey: r.supplierKey, levels: new Set(r.flags.map((f) => f.level)), region: r.regionStatus });
  if (isLeadScoring(scoring)) {
    return selectLeadShortlist(results.map((r) => ({
      ...common(r), group: r.priorityGroup ?? null, potential: r.score.total, contact: r.score.contact?.total ?? 0,
    })), scoring);
  }
  return selectShortlist(results.map((r) => ({ ...common(r), total: r.score.total, label: r.decision.label })), scoring);
}

/** JSON with object keys sorted at every level, so equal results always hash equally. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value instanceof Set) return stableStringify([...value].map(stableStringify).sort());
  if (value instanceof Map) return stableStringify(Object.fromEntries(value));
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function digest(suppliers: readonly SupplierResult[]): string {
  return createHash("sha256").update(stableStringify(suppliers), "utf8").digest("hex");
}
