/** Typed views of the versioned config kinds used by pure core logic (config/defaults/*.yaml). */
import { z } from "zod";

const condition = z.record(z.string(), z.unknown());

export const brandSchema = z.object({
  name_cn: z.string(),
  name_en: z.string(),
  aliases: z.array(z.string()).default([]),
  product_aliases: z.array(z.string()).default([]),
  /** Nicknames that also mean something else (雕牌, 铅笔, 小辣椒): recognise the brand only next to cosmetics wording, never searched. */
  context_aliases: z.array(z.string()).default([]),
  /** Focus products: a mention gives a `products` claim (brand.product) besides the brand. */
  products: z.record(z.string(), z.object({
    official_name: z.string(),
    common_names: z.array(z.string()).default([]),
    /** Shades or sizes asked for, code → name (5B → Nude Crush, 50ml → 50ml): a mention gives a `product_variants` claim. */
    variants: z.record(z.string(), z.string()).default({}),
    /** Other lines that share words with it (Candy Glaze, Lip Oil Stick): never read as this product. */
    exclude_names: z.array(z.string()).default([]),
  })).default({}),
  /** No Chinese name exists (Hourglass): name_cn may be Latin and queries add 彩妆. */
  latin_name_only: z.boolean().default(false),
  premium: z.boolean().default(false),
  /** The brand's own sites: pages there describe the brand, not a supplier. */
  official_domains: z.array(z.string()).default([]),
  /** Chinese names of the group that owns the brand (欧莱雅 for 兰蔻): its companies are the brand owner, not suppliers. */
  owner_names: z.array(z.string()).default([]),
});

export const citySchema = z.object({
  name_cn: z.string(),
  /** Display name in the Vietnamese UI and labels (falls back to name_cn). */
  name_vi: z.string().optional(),
  aliases: z.array(z.string()).default([]),
  province: z.string().nullable().default(null),
  admin_prefix: z.string().nullable().default(null),
  /** Administrative code (44, 4401, 440106) for address checks; defaults to a numeric admin_prefix. */
  region_code: z.string().regex(/^\d{2}(?:\d{2}){0,2}$/).nullable().default(null),
  area_codes: z.array(z.string()).default([]),
});

const supplierTypeTermsSchema = z.object({ label: z.string(), terms: z.array(z.string()).min(1) });

export const keywordsConfigSchema = z.object({
  brands: z.record(z.string(), brandSchema),
  cities: z.record(z.string(), citySchema),
  supplier_types: z.record(z.string(), supplierTypeTermsSchema).default({}),
  /** Placeholders: {brand_cn} {product_alias} {type_term} {city_cn}. */
  templates: z.array(z.string()).default([]),
  source_overrides: z
    .record(z.string(), z.object({ templates: z.array(z.string()).default([]), use_region_filter: z.boolean().default(false) }))
    .default({}),
  llm_variants: z
    .object({
      enabled: z.boolean().default(false),
      max: z.int().min(0).default(8),
      must_contain_any: z.array(z.enum(["brand", "product_alias"])).default(["brand", "product_alias"]),
      and_any: z.array(z.enum(["city", "type_term"])).default(["city", "type_term"]),
    })
    .prefault({}),
  max_queries: z.int().positive().default(30),
  /** Ready-made queries run verbatim (Bên A's keyword set), chosen per run. */
  query_packs: z.record(z.string(), z.object({
    label: z.string(),
    /** Lower runs first. */
    priority: z.int().default(5),
    /** Chosen when a run does not say which packs it wants. */
    default: z.boolean().default(false),
    /** Shown next to the pack (sources that need extra checks). */
    caution: z.string().optional(),
    /** Only for runs in these cities; empty = every city. */
    cities: z.array(z.string()).default([]),
    queries: z.array(z.string().min(1).max(100)).min(1),
  })).default({}),
  /** A pack query names no brand: its results are kept when they use one of these words instead. */
  pack_relevance_terms: z.array(z.string()).default([]),
});

export const classifyConfigSchema = z.object({
  labels: z.array(z.string()),
  near_types: z.record(z.string(), z.array(z.string())).default({}),
  rules: z
    .array(
      z.object({
        id: z.string(),
        when: condition,
        label: z.string(),
        reason: z.string(),
        /** Weak evidence (page wording): applies only when the LLM gave no usable suggestion. */
        fallback: z.boolean().default(false),
      }),
    )
    .default([]),
  /** Business-model tags: every matching rule adds its tag (a wholesaler can also retail and dropship). */
  tags: z.array(z.object({ id: z.string(), when: condition, tag: z.string() })).default([]),
});

export const riskConfigSchema = z.object({
  rules: z.array(
    z.object({
      id: z.string(),
      /** `check`: shown for someone to look at (conflicting sources), never penalised or excluded. */
      level: z.enum(["critical", "warning", "check", "note"]),
      when: condition,
      message: z.string(),
    }),
  ),
});

export const SCORING_CRITERIA = [
  "type_match", "legal_verified", "brand_mention", "crosscheck_level", "years_active", "city_match",
] as const;
export type ScoringCriterion = (typeof SCORING_CRITERIA)[number];

const criterionSchema = z.object({
  weight: z.number().min(0),
  full_at_years: z.number().default(5),
  zero_below_years: z.number().default(1),
});

const weightsSumTo100 = (weights: readonly number[]) => Math.abs(weights.reduce((sum, w) => sum + w, 0) - 100) < 1e-9;

export const legacyScoringConfigSchema = z
  .object({
    schema_ver: z.literal("1").optional(),
    criteria: z.record(z.enum(SCORING_CRITERIA), criterionSchema),
    warning_penalty: z.number().default(10),
    shortlist: z
      .object({
        size: z.number().int().default(30),
        min_score: z.number().default(0),
        exclude_levels: z.array(z.string()).default(["critical"]),
        exclude_types: z.array(z.string()).default(["oem", "unrelated"]),
        /** Suppliers proven to be elsewhere go to the "outside the area" list instead. */
        exclude_outside_region: z.boolean().default(true),
      })
      .prefault({}),
  })
  .refine((cfg) => SCORING_CRITERIA.every((name) => name in cfg.criteria), {
    message: `Scoring must define every criterion: ${SCORING_CRITERIA.join(", ")}`,
  })
  .refine((cfg) => weightsSumTo100(Object.values(cfg.criteria).map((c) => c.weight)), {
    message: "Criteria weights must sum to 100",
  });

export const CONTACT_CRITERIA = ["own_phone", "wechat", "contact_person", "email", "website_or_shop", "address"] as const;
export type ContactCriterion = (typeof CONTACT_CRITERIA)[number];
export const PRIORITY_GROUPS = ["A", "B", "C", "D"] as const;
export type PriorityGroup = (typeof PRIORITY_GROUPS)[number];

/** A criterion scores the best `s` among the signals whose condition holds (0 when none does). */
const leadCriterionSchema = z.object({
  weight: z.number().min(0),
  signals: z.array(z.object({ when: condition, s: z.number().min(0).max(1), reason: z.string() })).min(1),
});

/**
 * Lead scoring (Bên A, 23/10/2026): wholesale potential and contact completeness are separate scores,
 * and groups A–D order the shortlist. Missing registry data, prices or contacts never exclude a lead.
 */
export const leadScoringConfigSchema = z
  .object({
    schema_ver: z.literal("2"),
    potential: z.record(z.string(), leadCriterionSchema),
    contact: z.record(z.enum(CONTACT_CRITERIA), z.number().min(0)),
    contacts: z
      .object({
        /** Exhibition / trade-fair sites: phones there usually belong to the organiser. */
        organizer_hosts: z.array(z.string()).default([]),
        organizer_terms: z.string().default("主办|承办|组委会|展会|博览会|展览"),
        /** Marketplaces (jianke.com, jd.com…): their 400/800 numbers and 客服 lines are the platform's. */
        platform_hosts: z.array(z.string()).default([]),
        platform_terms: z.string().default("客服|平台|服务热线|投诉"),
        /** More phones than this on one lead: a store list or directory page, not the company's own numbers. */
        max_phones: z.int().positive().default(6),
      })
      .prefault({}),
    groups: z.object({
      high_potential: z.number().min(0).max(100),
      /** Below this, a reachable lead is not group C (a brand counter or duty-free shop with a phone). */
      c_min_potential: z.number().min(0).max(100).default(20),
      /** A lead with one of these (owned by the company itself) counts as reachable. */
      direct_channels: z.array(z.enum(CONTACT_CRITERIA)).min(1),
      /** Primary types that are never suppliers to approach (group D). */
      d_types: z.array(z.string()).default(["oem", "unrelated", "brand_owner"]),
      /** A lead whose every business tag is one of these is group D too. */
      d_only_tags: z.array(z.string()).default(["oem_odm", "ecommerce_ops"]),
      /** Primary types that are group D only when the lead shows no supplying tag (an OEM that also distributes is kept). */
      d_types_unless_supplying: z.array(z.string()).default([]),
      supplying_tags: z.array(z.string()).default(["wholesale", "multi_brand", "import_trading", "supply_chain"]),
    }),
    warning_penalty: z.number().default(10),
    shortlist: z
      .object({
        size: z.number().int().default(30),
        groups: z.array(z.enum(PRIORITY_GROUPS)).default(["A", "B", "C"]),
        exclude_levels: z.array(z.string()).default(["critical"]),
        exclude_outside_region: z.boolean().default(true),
      })
      .prefault({}),
  })
  .refine((cfg) => weightsSumTo100(Object.values(cfg.potential).map((c) => c.weight)), {
    message: "Potential criteria weights must sum to 100",
  })
  .refine((cfg) => CONTACT_CRITERIA.every((name) => name in cfg.contact), {
    message: `Contact scoring must define every criterion: ${CONTACT_CRITERIA.join(", ")}`,
  })
  .refine((cfg) => weightsSumTo100(Object.values(cfg.contact)), { message: "Contact criteria weights must sum to 100" });

/** Runs pinned to a schema_ver "1" version keep the original scoring unchanged. */
export const scoringConfigSchema = z.union([leadScoringConfigSchema, legacyScoringConfigSchema]);

export const dedupConfigSchema = z.object({
  name_ratio: z.number().default(92),
  address_ratio: z.number().default(85),
  max_entities_per_phone: z.number().int().default(3),
  shared_phone_blocklist: z.array(z.string()).default([]),
  platform_domains: z
    .array(z.string())
    .default([
      "1688.com", "taobao.com", "tmall.com", "jd.com", "baidu.com", "bing.com", "qq.com", "weixin.qq.com",
      "xiaohongshu.com", "douyin.com", "amap.com",
    ]),
  new_name_ratio: z.number().default(95),
});

export type Brand = z.infer<typeof brandSchema>;
export type City = z.infer<typeof citySchema>;
export type KeywordsConfig = z.infer<typeof keywordsConfigSchema>;
export type ClassifyConfig = z.infer<typeof classifyConfigSchema>;
export type ClassifyRule = ClassifyConfig["rules"][number];
export type RiskConfig = z.infer<typeof riskConfigSchema>;
export type RiskRule = RiskConfig["rules"][number];
export type LegacyScoringConfig = z.infer<typeof legacyScoringConfigSchema>;
export type LeadScoringConfig = z.infer<typeof leadScoringConfigSchema>;
export type ScoringConfig = LegacyScoringConfig | LeadScoringConfig;

export function isLeadScoring(cfg: ScoringConfig): cfg is LeadScoringConfig {
  return cfg.schema_ver === "2";
}
export type DedupConfig = z.infer<typeof dedupConfigSchema>;
export type Condition = Readonly<Record<string, unknown>>;

export const DEFAULT_DEDUP: DedupConfig = dedupConfigSchema.parse({});

/** The run's input resolved against keywords config. */
export interface RunTargets {
  readonly brandKeys: readonly string[];
  readonly cityKey: string;
  readonly supplierTypes: readonly string[];
}
