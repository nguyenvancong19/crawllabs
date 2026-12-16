/**
 * The configuration a run was pinned to (SAD 07 §7.3), parsed once per run and cached. The repo
 * defaults (`config/defaults/*.yaml`) are seeded as the first active versions.
 */
import {
  budgetConfigSchema,
  classifyConfigSchema,
  keywordsConfigSchema,
  llmConfigSchema,
  notifyConfigSchema,
  riskConfigSchema,
  runKeywords,
  scoringConfigSchema,
  sourcesConfigSchema,
  type BudgetConfig,
  type ClassifyConfig,
  type KeywordsConfig,
  type LlmConfig,
  type NotifyConfig,
  type RiskConfig,
  type ScoringConfig,
  type SourcesConfig,
} from "@sourcinghub/core";
import { loadConfigVersions, type ConfigKind, type Executor, type RunRecord } from "@sourcinghub/db";
import { exportConfigSchema } from "@sourcinghub/export";
import type { z } from "zod";

export interface RunConfig {
  readonly keywords: KeywordsConfig;
  readonly sources: SourcesConfig;
  readonly llm: LlmConfig;
  readonly budget: BudgetConfig;
  readonly notify: NotifyConfig;
  readonly classify: ClassifyConfig;
  readonly risk: RiskConfig;
  readonly scoring: ScoringConfig;
}

export { readDefaultConfigs } from "@sourcinghub/db";

/** Schema of each config kind, for validating a new version before it is saved. */
export const CONFIG_SCHEMAS: Readonly<Record<ConfigKind, z.ZodType>> = {
  keywords: keywordsConfigSchema,
  sources: sourcesConfigSchema,
  llm: llmConfigSchema,
  classify: classifyConfigSchema,
  risk: riskConfigSchema,
  scoring: scoringConfigSchema,
  export: exportConfigSchema,
  budget: budgetConfigSchema,
  notify: notifyConfigSchema,
};

function parseConfig(bodies: Partial<Record<ConfigKind, unknown>>): RunConfig {
  const need = (kind: ConfigKind) => {
    const body = bodies[kind];
    if (body === undefined) throw new Error(`Run has no ${kind} config version`);
    return body;
  };
  return {
    keywords: keywordsConfigSchema.parse(need("keywords")),
    sources: sourcesConfigSchema.parse(need("sources")),
    llm: llmConfigSchema.parse(need("llm")),
    budget: budgetConfigSchema.parse(need("budget")),
    notify: notifyConfigSchema.parse(need("notify")),
    classify: classifyConfigSchema.parse(need("classify")),
    risk: riskConfigSchema.parse(need("risk")),
    scoring: scoringConfigSchema.parse(need("scoring")),
  };
}

const MAX_CACHED_RUNS = 64;

/** Config versions are immutable, so a parsed set can be shared by every run pinned to it. */
export class RunConfigCache {
  private readonly cache = new Map<string, Promise<RunConfig>>();

  constructor(private readonly db: Executor) {}

  /** Keyed by the pinned version ids: a recompute with overrides re-pins the run and gets a new entry. */
  get(run: RunRecord): Promise<RunConfig> {
    const ids = Object.values(run.configVersions).filter((id): id is number => typeof id === "number");
    const key = [...ids].sort((a, b) => a - b).join(",");
    let config = this.cache.get(key);
    if (config) {
      // Most recently used last, so eviction drops configs nobody asked for in a while.
      this.cache.delete(key);
      this.cache.set(key, config);
    } else {
      config = loadConfigVersions(this.db, ids).then((versions) => parseConfig(Object.fromEntries(versions.map((v) => [v.kind, v.body]))));
      config.catch(() => this.cache.delete(key));
      this.cache.set(key, config);
      if (this.cache.size > MAX_CACHED_RUNS) this.cache.delete(this.cache.keys().next().value!);
    }
    return config.then((base) => {
      let scoring = base.scoring;
      if (run.brandKeys.some(key => key.startsWith("product:")) && run.supplierTypes.includes("oem")) {
        scoring = scoring.schema_ver === "2"
          ? {...scoring, groups: {...scoring.groups,
              d_types: scoring.groups.d_types.filter(t => t !== "oem"),
              d_types_unless_supplying: scoring.groups.d_types_unless_supplying.filter(t => t !== "oem"),
              d_only_tags: scoring.groups.d_only_tags.filter(t => t !== "oem_odm")}}
          : {...scoring, shortlist: {...scoring.shortlist, exclude_types: scoring.shortlist.exclude_types.filter(t => t !== "oem")}};
      }
      const llm = run.brandKeys.some(key => key.startsWith("product:")) && base.llm.tasks.extract
        ? {...base.llm, tasks: {...base.llm.tasks, extract: {...base.llm.tasks.extract, prompt:"extract@v2"}}}
        : base.llm;
      return {...base, scoring, llm, keywords: runKeywords(base.keywords, run.brandKeys, run.extraKeywords, run.criteria?.sourcing)};
    });
  }
}
