/** Scoring 0–100 with per-criterion explanations, and shortlist selection (SAD 05 §5.10, PL01 §7). */
import type { TypeDecision } from "./classify.ts";
import type { ClassifyConfig, LegacyScoringConfig, ScoringCriterion } from "./config.ts";
import type { VerificationMap, VerificationStatus } from "./crosscheck.ts";
import { claimValue } from "./models.ts";
import { parseAddress } from "./normalize/address.ts";
import { checkRegion, type RegionCheck } from "./normalize/regions.ts";
import { isValidUscc } from "./normalize/uscc.ts";
import type { RiskFlag } from "./risk.ts";
import { ageYears, cityOf, claimsOf, type SupplierContext } from "./rules.ts";

const GOOD: ReadonlySet<VerificationStatus> = new Set(["verified", "cross_checked"]);

export interface CriterionScore {
  readonly weight: number;
  readonly s: number;
  readonly points: number;
  readonly reason: string;
  readonly claimIds: readonly number[];
}

export interface Penalty {
  readonly warningCount: number;
  readonly perWarning: number;
  readonly points: number;
}

export interface ScoreResult {
  readonly total: number;
  /** Legacy (v1) criteria, or the lead scoring's potential criteria. */
  readonly breakdown: Readonly<Record<string, CriterionScore>>;
  readonly penalty: Penalty;
  /** Lead scoring only: contact completeness, a separate 0–100 score. */
  readonly contact?: { readonly total: number; readonly breakdown: Readonly<Record<string, CriterionScore>> };
}

export interface LegacyScoreResult extends ScoreResult {
  readonly breakdown: Readonly<Record<ScoringCriterion, CriterionScore>>;
}

interface Partial {
  readonly s: number;
  readonly reason: string;
  readonly claimIds?: readonly number[];
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

function typeMatch(decision: TypeDecision, wanted: readonly string[], classify: ClassifyConfig): Partial {
  if (wanted.includes(decision.label)) return { s: 1, reason: `Đúng loại đã chọn (${decision.label})` };
  const near = new Set(wanted.flatMap((w) => classify.near_types[w] ?? []));
  if (near.has(decision.label)) return { s: 0.5, reason: `Loại gần (${decision.label})` };
  return { s: 0, reason: `Không đúng loại (${decision.label})` };
}

function legalVerified(ctx: SupplierContext, checks: VerificationMap): Partial {
  for (const field of ["uscc", "legal_name"] as const) {
    const check = checks[field];
    if (check?.status === "verified") return { s: 1, reason: "Pháp nhân đã xác minh qua tra cứu", claimIds: check.claimIds };
  }
  const valid = claimsOf(ctx, "uscc").find((c) => isValidUscc(claimValue(c)));
  if (valid) return { s: 0.5, reason: "Có mã tín dụng hợp lệ, chưa tra cứu", claimIds: [valid.id] };
  return { s: 0, reason: "Không có mã tín dụng hợp lệ" };
}

function brandMention(ctx: SupplierContext): Partial {
  const claims = claimsOf(ctx, "brands").filter((c) => ctx.targets.brandKeys.includes(claimValue(c)));
  const groups = new Set(claims.map((c) => c.sourceGroup));
  const claimIds = claims.map((c) => c.id).sort((a, b) => a - b);
  if (groups.size >= 2) return { s: 1, reason: `Nhắc brand mục tiêu ở ${groups.size} nguồn độc lập`, claimIds };
  if (groups.size === 1) return { s: 0.5, reason: "Nhắc brand mục tiêu ở 1 nguồn", claimIds };
  return { s: 0, reason: "Không thấy nhắc brand mục tiêu" };
}

function crosscheckLevel(checks: VerificationMap): Partial {
  const fields = ["legal_name", "phone", "address"] as const;
  const good = fields.flatMap((f) => (checks[f] && GOOD.has(checks[f].status) ? [checks[f]] : []));
  return {
    s: good.length / fields.length,
    reason: `${good.length}/3 trường (tên, SĐT, địa chỉ) đạt đối chiếu`,
    claimIds: good.flatMap((c) => c.claimIds).sort((a, b) => a - b),
  };
}

function yearsActive(ctx: SupplierContext, fullAt: number, zeroBelow: number): Partial {
  const known = ageYears(ctx);
  if (!known) return { s: 0, reason: "Không rõ thời gian hoạt động" };
  const { years, basis } = known;
  const s = years < zeroBelow ? 0 : years >= fullAt ? 1 : (years - zeroBelow) / (fullAt - zeroBelow);
  return { s, reason: `Hoạt động khoảng ${years.toFixed(1)} năm`, claimIds: basis.claimId === null ? [] : [basis.claimId] };
}

function cityMatch(ctx: SupplierContext): Partial {
  const city = cityOf(ctx);
  const names = new Set([city.name_cn, ...city.aliases].map((n) => n.replace(/市$/, "")));
  const inside = (address: string) =>
    city.region_code ? checkRegion(address, city.region_code) === "match" : names.has(parseAddress(address).city ?? "");
  const hit = claimsOf(ctx, "address").find((c) => inside(claimValue(c)));
  return hit
    ? { s: 1, reason: "Địa chỉ đúng thành phố đã chọn", claimIds: [hit.id] }
    : { s: 0, reason: "Không có địa chỉ khớp thành phố đã chọn" };
}

export function scoreSupplier(
  ctx: SupplierContext,
  decision: TypeDecision,
  checks: VerificationMap,
  flags: readonly RiskFlag[],
  scoring: LegacyScoringConfig,
  classify: ClassifyConfig,
): LegacyScoreResult {
  const years = scoring.criteria.years_active;
  const partials: Record<ScoringCriterion, Partial> = {
    type_match: typeMatch(decision, ctx.targets.supplierTypes, classify),
    legal_verified: legalVerified(ctx, checks),
    brand_mention: brandMention(ctx),
    crosscheck_level: crosscheckLevel(checks),
    years_active: yearsActive(ctx, years.full_at_years, years.zero_below_years),
    city_match: cityMatch(ctx),
  };
  const breakdown = Object.fromEntries(
    Object.entries(partials).map(([name, p]) => {
      const weight = scoring.criteria[name as ScoringCriterion].weight;
      return [name, { weight, s: round(p.s, 4), points: round(weight * p.s, 2), reason: p.reason, claimIds: p.claimIds ?? [] }];
    }),
  ) as Record<ScoringCriterion, CriterionScore>;
  const warnings = flags.filter((f) => f.level === "warning").length;
  const penalty = { warningCount: warnings, perWarning: scoring.warning_penalty, points: warnings * scoring.warning_penalty };
  const raw = Object.values(breakdown).reduce((sum, c) => sum + c.points, 0) - penalty.points;
  return { total: round(Math.min(100, Math.max(0, raw)), 2), breakdown, penalty };
}

export interface ShortlistCandidate {
  readonly supplierKey: string;
  readonly total: number;
  readonly label: string;
  readonly levels: ReadonlySet<string>;
  readonly region?: RegionCheck;
}

/** supplierKey → rank (1-based) for suppliers that make the shortlist. */
export function selectShortlist(candidates: readonly ShortlistCandidate[], scoring: LegacyScoringConfig): Map<string, number> {
  const rules = scoring.shortlist;
  const eligible = candidates.filter(
    (c) =>
      c.total >= rules.min_score &&
      !rules.exclude_types.includes(c.label) &&
      !rules.exclude_levels.some((level) => c.levels.has(level)) &&
      !(rules.exclude_outside_region && c.region === "outside"),
  );
  const ranked = [...eligible]
    .sort((a, b) => b.total - a.total || (a.supplierKey < b.supplierKey ? -1 : a.supplierKey > b.supplierKey ? 1 : 0))
    .slice(0, rules.size);
  return new Map(ranked.map((c, i) => [c.supplierKey, i + 1]));
}
