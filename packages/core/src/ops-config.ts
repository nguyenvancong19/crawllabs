/** Typed views of the operational config kinds: llm.yaml, budget.yaml, notify.yaml (SAD 06, 04 §4.4, 09). */
import { z } from "zod";

export const STRUCTURED_MODES = ["strict", "tool", "json_mode"] as const;
export type StructuredMode = (typeof STRUCTURED_MODES)[number];
export const LLM_TASKS = ["keyword_variants", "extract", "classify"] as const;
export type LlmTask = (typeof LLM_TASKS)[number];

const providerSchema = z.object({
  secret: z.string(),
  // The API key travels with every request: never over plain HTTP.
  api_base: z.url({ protocol: /^https$/, error: "api_base phải là URL https" }).nullable().default(null),
  structured: z.enum(STRUCTURED_MODES).default("json_mode"),
});

const taskSchema = z.object({
  model: z.string(),
  fallbacks: z.array(z.string()).default([]),
  temperature: z.number().min(0).max(2).default(0),
  max_input_tokens: z.int().positive().default(12_000),
  max_output_tokens: z.int().positive().default(2_000),
  mode: z.enum(["realtime", "batch"]).default("realtime"),
  structured: z.enum(["auto", ...STRUCTURED_MODES]).default("auto"),
  /** extract only: pages per flush and how long fetches wait to be batched (SAD 04 §4.3). */
  micro_batch: z.object({ size: z.int().min(1).max(64).default(8), wait_s: z.int().min(1).default(20) }).prefault({}),
  prompt: z.string(),
});

const priceSchema = z.object({ input_per_mtok: z.number().min(0), output_per_mtok: z.number().min(0) });

export const llmConfigSchema = z.object({
  providers: z.record(z.string(), providerSchema),
  tasks: z.partialRecord(z.enum(LLM_TASKS), taskSchema),
  limits: z
    .record(z.string(), z.object({ rpm: z.int().positive(), tpm: z.int().positive(), concurrency: z.int().positive().default(8) }))
    .default({}),
  pricing: z.record(z.string(), priceSchema).default({}),
});

export type LlmConfig = z.infer<typeof llmConfigSchema>;
export type LlmTaskConfig = z.infer<typeof taskSchema>;
export type ModelPrice = z.infer<typeof priceSchema>;

/** `provider/model` → its parts; the model id itself may contain `/` (OpenRouter). */
export function splitModel(ref: string): { provider: string; model: string } {
  const slash = ref.indexOf("/");
  if (slash <= 0 || slash === ref.length - 1) throw new Error(`Model must be "provider/model": ${ref}`);
  return { provider: ref.slice(0, slash), model: ref.slice(slash + 1) };
}

/**
 * Problems that block activating an llm config: unknown providers and models without a price
 * (AI SDK has no price table, ADR 0013). Kept out of the schema so placeholder defaults still parse.
 */
export function llmConfigIssues(cfg: LlmConfig): string[] {
  const issues: string[] = [];
  for (const [task, taskCfg] of Object.entries(cfg.tasks)) {
    for (const ref of [taskCfg.model, ...taskCfg.fallbacks]) {
      let provider: string;
      try {
        provider = splitModel(ref).provider;
      } catch (error) {
        issues.push(`tasks.${task}: ${(error as Error).message}`);
        continue;
      }
      if (!cfg.providers[provider]) issues.push(`tasks.${task}: provider "${provider}" chưa khai báo trong providers`);
      if (!cfg.pricing[ref]) issues.push(`tasks.${task}: thiếu giá cho "${ref}" trong pricing`);
    }
  }
  return issues;
}

const spend = z.object({ serp: z.number().min(0), llm: z.number().min(0) });

export const budgetConfigSchema = z.object({
  currency: z.literal("USD").default("USD"),
  per_run: spend,
  per_month: spend,
  warn_ratio: z.number().gt(0).lt(1).default(0.8),
  on_exceed: z.enum(["skip_source", "fail_run"]).default("skip_source"),
  /** Exchange rate for VND figures in the UI and reports. */
  usd_to_vnd: z.number().positive().default(26_000),
});

export type BudgetConfig = z.infer<typeof budgetConfigSchema>;
export type BudgetGroup = keyof z.infer<typeof spend>;

const channelRef = z.enum(["telegram", "email", "webhook"]);
export type NotifyChannel = z.infer<typeof channelRef>;

export const notifyConfigSchema = z.object({
  channels: z.object({
    telegram: z.object({ enabled: z.boolean(), secret: z.string(), chat_id: z.string() }).optional(),
    email: z.object({ enabled: z.boolean(), smtp_secret: z.string(), to: z.array(z.email()) }).optional(),
    webhook: z
      .object({ enabled: z.boolean(), url: z.string(), hmac_secret: z.string() })
      .refine((hook) => !hook.enabled || z.url({ protocol: /^https?$/ }).safeParse(hook.url).success, {
        message: "webhook.url phải là URL http(s) khi bật",
        path: ["url"],
      })
      .optional(),
  }),
  events: z.record(
    z.string(),
    z.union([z.array(channelRef), z.object({ channels: z.array(channelRef), only_status: z.array(z.string()).optional() })]),
  ),
});

export type NotifyConfig = z.infer<typeof notifyConfigSchema>;

/** Upgrade only bundled keyword prompts; custom prompts and provider/model settings are preserved. */
export function keywordVariantsConfig(cfg: LlmConfig): LlmConfig {
  const task = cfg.tasks.keyword_variants;
  if (!task || !["keyword_variants@v1", "keyword_variants@v2"].includes(task.prompt)) return cfg;
  return { ...cfg, tasks: { ...cfg.tasks, keyword_variants: { ...task, prompt: "keyword_variants@v3" } } };
}
