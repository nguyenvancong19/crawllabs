import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import {
  classifyConfigSchema,
  keywordsConfigSchema,
  leadScoringConfigSchema,
  legacyScoringConfigSchema,
  riskConfigSchema,
  type LeadScoringConfig,
  type LegacyScoringConfig,
  type RunTargets,
} from "../src/config.ts";
import type { Claim } from "../src/models.ts";
import type { PipelineConfig } from "../src/snapshot.ts";

const CONFIG_DIR = new URL("../../../config/defaults/", import.meta.url);
/** classify / risk / scoring as they were before lead scoring: runs pinned to them must behave exactly the same. */
const LEGACY_DIR = new URL("./legacy/", import.meta.url);
export const TODAY = "2026-10-01";
const COLLECTED = "2026-10-01T00:00:00Z";

function loadYaml(name: string, dir = CONFIG_DIR): unknown {
  return parse(readFileSync(fileURLToPath(new URL(name, dir)), "utf8"));
}

const keywords = keywordsConfigSchema.parse(loadYaml("keywords.yaml"));

export const pipelineCfg: PipelineConfig & { readonly scoring: LegacyScoringConfig } = {
  keywords,
  classify: classifyConfigSchema.parse(loadYaml("classify_rules.yaml", LEGACY_DIR)),
  risk: riskConfigSchema.parse(loadYaml("risk_rules.yaml", LEGACY_DIR)),
  scoring: legacyScoringConfigSchema.parse(loadYaml("scoring.yaml", LEGACY_DIR)),
};

/** The shipped defaults (lead scoring, schema_ver "2"). */
export const leadPipelineCfg: PipelineConfig & { readonly scoring: LeadScoringConfig } = {
  keywords,
  classify: classifyConfigSchema.parse(loadYaml("classify_rules.yaml")),
  risk: riskConfigSchema.parse(loadYaml("risk_rules.yaml")),
  scoring: leadScoringConfigSchema.parse(loadYaml("scoring.yaml")),
};

export const targets: RunTargets = {
  brandKeys: ["estee_lauder", "lancome"],
  cityKey: "guangzhou",
  supplierTypes: ["trading"],
};

interface ClaimOptions {
  readonly group: string;
  readonly mention?: string;
  readonly norm?: string;
  readonly quote?: string;
  readonly sourceType?: string;
  readonly attrs?: Record<string, unknown>;
}

let nextId = 1;

export function claim(field: string, value: string, options: ClaimOptions): Claim {
  const id = nextId++;
  const { group } = options;
  return {
    id,
    evidenceId: 1000 + id,
    field,
    rawValue: value,
    normValue: options.norm ?? value,
    quote: options.quote ?? value,
    sourceType: options.sourceType ?? "website",
    sourceGroup: group,
    mentionKey: options.mention ?? group,
    collectedAt: COLLECTED,
    url: `https://${group.split(":").slice(1).join(":") || group}/p/${id}`,
    attrs: options.attrs ?? {},
  };
}
