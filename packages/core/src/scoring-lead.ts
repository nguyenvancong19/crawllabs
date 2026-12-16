/**
 * Lead scoring (scoring `schema_ver: "2"`, Bên A 23/10/2026): wholesale potential and contact
 * completeness are separate 0–100 scores, and groups A–D order the shortlist. A missing fact scores
 * nothing for its criterion but is never held against the lead: no registry, price or contact data
 * puts a supplier in group D.
 */
import type { TypeDecision } from "./classify.ts";
import { CONTACT_CRITERIA, type ContactCriterion, type LeadScoringConfig, type PriorityGroup } from "./config.ts";
import { contactCriteriaMet, type ContactPoint } from "./contacts.ts";
import type { RegionCheck } from "./normalize/regions.ts";
import type { RiskFlag } from "./risk.ts";
import { evaluate, type SupplierContext } from "./rules.ts";
import type { CriterionScore, ScoreResult } from "./scoring.ts";

/** What to do next with a lead: find a way to reach it, check conflicting or thin facts, or contact it. */
export type FollowUp = "need_contact" | "need_check" | "ready";

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

const NO_SIGNAL = "Chưa thấy dấu hiệu (không có nghĩa là không có)";

const CONTACT_LABELS: Readonly<Record<ContactCriterion, string>> = {
  own_phone: "SĐT của công ty",
  wechat: "WeChat",
  contact_person: "người liên hệ",
  email: "email",
  website_or_shop: "website / gian hàng / tài khoản",
  address: "địa chỉ",
};

function criterion(weight: number, s: number, reason: string, claimIds: readonly number[]): CriterionScore {
  return { weight, s: round(s, 4), points: round(weight * s, 2), reason, claimIds };
}

function potentialCriterion(config: LeadScoringConfig["potential"][string], ctx: SupplierContext): CriterionScore {
  let best: { s: number; reason: string; claimIds: number[] } | null = null;
  for (const signal of config.signals) {
    if (best && signal.s <= best.s) continue;
    const hit = evaluate(signal.when, ctx);
    if (hit) best = { s: signal.s, reason: signal.reason, claimIds: hit.claimId === null ? [] : [hit.claimId] };
  }
  return criterion(config.weight, best?.s ?? 0, best?.reason ?? NO_SIGNAL, best?.claimIds ?? []);
}

function contactScore(points: readonly ContactPoint[], cfg: LeadScoringConfig): NonNullable<ScoreResult["contact"]> {
  const met = contactCriteriaMet(points);
  const breakdown = Object.fromEntries(
    CONTACT_CRITERIA.map((name) => {
      const found = met.get(name) ?? [];
      const label = CONTACT_LABELS[name];
      const reason = found[0] ? `Có ${label}: ${found[0].value}` : `Chưa có ${label}`;
      return [name, criterion(cfg.contact[name], found.length > 0 ? 1 : 0, reason, found.flatMap((p) => p.claimIds).sort((a, b) => a - b))];
    }),
  );
  return { total: round(Object.values(breakdown).reduce((sum, c) => sum + c.points, 0), 2), breakdown };
}

export function scoreLead(ctx: SupplierContext, flags: readonly RiskFlag[], points: readonly ContactPoint[], cfg: LeadScoringConfig): ScoreResult {
  const breakdown = Object.fromEntries(Object.entries(cfg.potential).map(([name, c]) => [name, potentialCriterion(c, ctx)]));
  const warnings = flags.filter((f) => f.level === "warning").length;
  const penalty = { warningCount: warnings, perWarning: cfg.warning_penalty, points: warnings * cfg.warning_penalty };
  const raw = Object.values(breakdown).reduce((sum, c) => sum + c.points, 0) - penalty.points;
  return { total: round(Math.min(100, Math.max(0, raw)), 2), breakdown, penalty, contact: contactScore(points, cfg) };
}

export interface LeadFacts {
  readonly decision: TypeDecision;
  readonly tags: readonly string[];
  readonly flags: readonly RiskFlag[];
  readonly score: ScoreResult;
}

/**
 * D: not a supplier to approach or a serious risk. A/B: high potential with / without a direct
 * channel. C: reachable with some sign of supplying (a brand counter with a phone is not C).
 */
export function priorityGroup(lead: LeadFacts, cfg: LeadScoringConfig): PriorityGroup | null {
  const { groups } = cfg;
  const onlyExcludedTags = lead.tags.length > 0 && lead.tags.every((tag) => groups.d_only_tags.includes(tag));
  const supplying = lead.tags.some((tag) => groups.supplying_tags.includes(tag));
  const notSupplier = groups.d_types.includes(lead.decision.label) || (groups.d_types_unless_supplying.includes(lead.decision.label) && !supplying);
  if (lead.flags.some((f) => f.level === "critical") || notSupplier || onlyExcludedTags) return "D";
  const reachable = groups.direct_channels.some((name) => (lead.score.contact?.breakdown[name]?.s ?? 0) > 0);
  const high = lead.score.total >= groups.high_potential;
  if (high) return reachable ? "A" : "B";
  return reachable && lead.score.total >= groups.c_min_potential ? "C" : null;
}

export function followUp(group: PriorityGroup | null, flags: readonly RiskFlag[]): FollowUp | null {
  if (group === "B") return "need_contact";
  if (group === "C" || (group === "A" && flags.some((f) => f.level === "check"))) return "need_check";
  return group === "A" ? "ready" : null;
}

export interface LeadCandidate {
  readonly supplierKey: string;
  readonly group: PriorityGroup | null;
  readonly potential: number;
  readonly contact: number;
  readonly levels: ReadonlySet<string>;
  readonly region?: RegionCheck;
}

/** supplierKey → rank: shortlisted groups in config order, then potential, then contact completeness. */
export function selectLeadShortlist(candidates: readonly LeadCandidate[], cfg: LeadScoringConfig): Map<string, number> {
  const rules = cfg.shortlist;
  const order = (c: LeadCandidate) => rules.groups.indexOf(c.group as PriorityGroup);
  const ranked = candidates
    .filter((c) => order(c) >= 0
      && !rules.exclude_levels.some((level) => c.levels.has(level))
      && !(rules.exclude_outside_region && c.region === "outside"))
    .sort((a, b) => order(a) - order(b) || b.potential - a.potential || b.contact - a.contact
      || (a.supplierKey < b.supplierKey ? -1 : a.supplierKey > b.supplierKey ? 1 : 0))
    .slice(0, rules.size);
  return new Map(ranked.map((c, i) => [c.supplierKey, i + 1]));
}
