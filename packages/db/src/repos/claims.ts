/** Claims (SAD 07): immutable facts with their quote; duplicates per (evidence, field, value) are ignored. */
import { createHash } from "node:crypto";

import type { Executor } from "../kysely.ts";

export interface NewClaim {
  readonly field: string;
  readonly rawValue: string;
  readonly normValue: string | null;
  readonly attrs: Readonly<Record<string, unknown>>;
  readonly quote: string;
  readonly sourceType: string;
  readonly sourceGroup: string;
  readonly extractedBy: "llm" | "dom" | "api" | "manual" | "rules";
  readonly llmCallId?: number | null;
}

export async function insertClaims(db: Executor, evidenceId: number, collectedAt: Date, claims: readonly NewClaim[]): Promise<number> {
  if (claims.length === 0) return 0;
  const rows = await db
    .insertInto("claim")
    .values(
      claims.map((c) => ({
        evidence_id: evidenceId,
        field: c.field,
        raw_value: c.rawValue,
        norm_value: c.normValue,
        norm_sha256: createHash("sha256").update(c.normValue ?? c.rawValue, "utf8").digest("hex"),
        attrs: JSON.stringify(c.attrs),
        quote: c.quote,
        source_type: c.sourceType,
        source_group: c.sourceGroup,
        extracted_by: c.extractedBy,
        llm_call_id: c.llmCallId ?? null,
        collected_at: collectedAt,
      })),
    )
    .onConflict((oc) => oc.columns(["evidence_id", "field", "norm_sha256"]).doNothing())
    .returning("id")
    .execute();
  return rows.length;
}
