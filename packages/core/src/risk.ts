/** Risk flags from `risk_rules.yaml` (SAD 05 §5.9). Every flag carries its basis. */
import type { RiskConfig, RiskRule } from "./config.ts";
import { DeferredRuleError, evaluate, references, validateCondition, type SupplierContext } from "./rules.ts";

export const RISK_LEVELS = ["critical", "warning", "check", "note"] as const;

export interface RiskFlag {
  readonly ruleId: string;
  readonly level: string;
  readonly message: string;
  readonly claimId: number | null;
  readonly computed: Readonly<Record<string, unknown>>;
}

export function validateRiskConfig(cfg: RiskConfig): void {
  const ids = cfg.rules.map((rule) => rule.id);
  if (new Set(ids).size !== ids.length) throw new Error("Duplicate risk rule ids");
  for (const rule of cfg.rules) {
    if (!(RISK_LEVELS as readonly string[]).includes(rule.level)) throw new Error(`Rule ${rule.id}: unknown level ${rule.level}`);
    validateCondition(rule.when);
  }
}

function evaluateRules(rules: readonly RiskRule[], ctx: SupplierContext): RiskFlag[] {
  const flags: RiskFlag[] = [];
  for (const rule of rules) {
    let result;
    try {
      result = evaluate(rule.when, ctx);
    } catch (error) {
      if (error instanceof DeferredRuleError) continue;
      throw error;
    }
    if (result) flags.push({ ruleId: rule.id, level: rule.level, message: rule.message, claimId: result.claimId, computed: result.computed });
  }
  return flags;
}

/** Rules that do not depend on shortlist membership; these feed scoring and exclusion. */
export function preShortlistFlags(ctx: SupplierContext, cfg: RiskConfig): RiskFlag[] {
  return evaluateRules(cfg.rules.filter((rule) => !references(rule.when, "in_shortlist")), ctx);
}

/** Display-only rules that need `inShortlist` (e.g. REGISTRY_PENDING). */
export function postShortlistFlags(ctx: SupplierContext, cfg: RiskConfig): RiskFlag[] {
  return evaluateRules(cfg.rules.filter((rule) => references(rule.when, "in_shortlist")), ctx);
}
