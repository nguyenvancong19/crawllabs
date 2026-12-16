/**
 * Supplier type (SAD 05 §5.7): config rules override the LLM suggestion; `fallback` rules (weak page
 * wording such as 批发) only decide when the LLM had nothing usable, then the default.
 */
import type { ClassifyConfig } from "./config.ts";
import type { LlmTypeSuggestion } from "./models.ts";
import { evaluate, validateCondition, type SupplierContext } from "./rules.ts";

export const FALLBACK_LABEL = "unrelated";
export const FALLBACK_REASON = "Chưa đủ thông tin để phân loại";

export interface TypeDecision {
  readonly label: string;
  /** `rule:<id>` | `llm` | `default` */
  readonly source: string;
  readonly reason: string;
  /** Decided by a fallback rule: an LLM suggestion would still be worth asking for. */
  readonly fallback?: boolean;
}

export function validateClassifyConfig(cfg: ClassifyConfig): void {
  for (const rule of cfg.rules) {
    validateCondition(rule.when);
    if (!cfg.labels.includes(rule.label)) throw new Error(`Rule ${rule.id} uses unknown label ${rule.label}`);
  }
  for (const rule of cfg.tags) validateCondition(rule.when);
}

/** Every business-model tag whose rule holds, in config order without repeats. */
export function businessTags(ctx: SupplierContext, cfg: ClassifyConfig): string[] {
  return [...new Set(cfg.tags.filter((rule) => evaluate(rule.when, ctx)).map((rule) => rule.tag))];
}

export function classify(ctx: SupplierContext, cfg: ClassifyConfig, llm: LlmTypeSuggestion | null): TypeDecision {
  for (const rule of cfg.rules) {
    if (!rule.fallback && evaluate(rule.when, ctx)) return { label: rule.label, source: `rule:${rule.id}`, reason: rule.reason };
  }
  if (llm && cfg.labels.includes(llm.label)) return { label: llm.label, source: "llm", reason: llm.reason };
  for (const rule of cfg.rules) {
    if (rule.fallback && evaluate(rule.when, ctx)) return { label: rule.label, source: `rule:${rule.id}`, reason: rule.reason, fallback: true };
  }
  return { label: FALLBACK_LABEL, source: "default", reason: FALLBACK_REASON };
}
