/** Typed view of `sources.yaml` (SAD 05 §5.2). Only the parts the workers read are strict. */
import { z } from "zod";

import { compileRuleRegex } from "./rules.ts";

const DURATION = /^(\d+)(s|m|h)$/;

/** `60s`, `5m`, `1h` → seconds. */
export function durationSeconds(text: string): number {
  const match = DURATION.exec(text);
  if (!match) throw new Error(`Invalid duration: ${text}`);
  return Number(match[1]) * { s: 1, m: 60, h: 3_600 }[match[2] as "s" | "m" | "h"];
}

const rateSchema = z.object({ per: z.string().regex(DURATION), count: z.int().positive() });
const circuitSchema = z.object({ failure_threshold: z.int().positive().default(5), cooldown_s: z.int().positive().default(600) });

const serpSchema = z.object({
  enabled: z.boolean().default(true),
  provider: z.literal("dataforseo").default("dataforseo"),
  mode: z.enum(["standard", "live"]).default("standard"),
  depth: z.int().min(10).max(700).default(50),
  location_code: z.int().default(2156),
  /** Baidu only supports `zh_CN`; the Bing code is confirmed in the week-1 spike. */
  language: z.string().default("zh_CN"),
  rate: rateSchema.default({ per: "60s", count: 100 }),
  exclude_ads: z.boolean().default(true),
  /** Conservative reservation per 10 SERP results until the actual task price is known (USD). */
  est_cost_usd: z.number().positive().default(0.003),
  poll_after_s: z.int().positive().default(20),
  circuit: circuitSchema.prefault({}),
  /** Restricts results to one site (` site:<domain>` is added when the query is sent). */
  site_filter: z.string().regex(/^[a-z0-9.-]+$/).nullable().default(null),
});

/** An admin-editable RE2 pattern: a broken one is refused when the config is saved, not at fetch time. */
const rulePattern = (fallback: string) =>
  z
    .string()
    .default(fallback)
    .superRefine((pattern, ctx) => {
      try {
        compileRuleRegex(pattern);
      } catch (error) {
        ctx.addIssue({ code: "custom", message: (error as Error).message });
      }
    });

/**
 * Search results that are never leads (core/serp-filter.ts), dropped before fetching. Defaults are
 * permissive so config versions saved before this key keep their behaviour (gambling is always
 * blocked in code); the shipped YAML enables the full lists.
 */
const serpFilterSchema = z.object({
  /** group → domains; `name.*` matches any TLD (interflora.com, interflora.co.uk). */
  blocked_domain_groups: z.record(z.string(), z.array(z.string())).default({}),
  /** RE2 pattern on the lower-cased result / page title. */
  blocked_title: rulePattern(""),
  /** Title + snippet must contain Chinese (sources are Chinese-market searches). */
  require_chinese: z.boolean().default(false),
  /** Title + snippet must name a target brand, alias or product (core/relevance.ts). */
  require_brand_mention: z.boolean().default(false),
});

export type SerpFilterConfig = z.infer<typeof serpFilterSchema>;

/**
 * Non-supplier pages (core/page-kind.ts). Patterns are RE2 regexes matched against the lower-cased
 * title / URL path; hosts match themselves and their sub-domains.
 */
const pageKindSchema = z.object({
  /** Default true keeps versions saved before the key existed as they were; the shipped YAML sets false. */
  exclude_brand_official: z.boolean().default(true),
  publisher_hosts: z
    .array(z.string())
    .default([
      "baijiahao.baidu.com", "mp.weixin.qq.com", "zhuanlan.zhihu.com", "toutiao.com", "163.com", "sohu.com", "sina.com.cn", "sina.cn",
      "ifeng.com", "qq.com", "xinhuanet.com", "people.com.cn", "chinanews.com.cn", "thepaper.cn", "jiemian.com", "dayoo.com",
      "yicai.com", "36kr.com", "huxiu.com", "pclady.com.cn", "onlylady.com", "yoka.com", "rayli.com.cn", "github.com",
    ]),
  recruitment_hosts: z.array(z.string()).default(["liepin.com", "zhaopin.com", "51job.com", "zhipin.com", "lagou.com", "58.com", "ganji.com", "job5156.com"]),
  recruitment_title: rulePattern("招聘|诚聘|急聘|求职|职位|岗位|薪资|hiring|job opening"),
  editorial_path: rulePattern("/(?:news|blogs?|articles?|press|reviews?|zixun|xinwen|资讯|新闻|评测)(?:/|[._-]|$)"),
  editorial_title: rulePattern("评测|测评|使用心得|好用吗|怎么样|排行榜|选购指南|真假鉴别|怎么辨别|新闻|资讯|review|blog|buying guide"),
  jsonld_editorial_types: z.array(z.string()).default(["Article", "NewsArticle", "BlogPosting", "Review", "ReportageNewsArticle"]),
});

export type PageKindConfig = z.infer<typeof pageKindSchema>;

/**
 * Proxy for pages the direct route cannot reach (HĐ 6.4: an approved proxy only, off by default).
 * `fallback`: direct first; a domain whose direct circuit is open, or a page that timed out or got
 * 403/503, goes through the proxy. `always`: every page through it.
 */
const websiteProxySchema = z.object({
  label: z.string().min(1).nullable().default(null),
  use: z.enum(["fallback", "always"]).default("fallback"),
});
export type WebsiteProxyConfig = z.infer<typeof websiteProxySchema>;

const websiteSchema = z.object({
  enabled: z.boolean().default(true),
  egress: z.string().default("sg"),
  proxy: websiteProxySchema.prefault({}),
  concurrency: z.int().positive().default(16),
  per_domain: z
    .object({ rate: rateSchema.default({ per: "6s", count: 1 }), delay_jitter_s: z.tuple([z.number(), z.number()]).default([1, 4]) })
    .prefault({}),
  timeout_s: z.int().positive().default(30),
  max_body_mb: z.number().positive().default(8),
  max_redirects: z.int().min(0).max(10).default(5),
  render: z.enum(["http", "browser", "auto"]).default("auto"),
  render_threshold_chars: z.int().default(300),
  max_pages_per_domain: z.int().min(1).default(4),
  subpage_anchors: z.array(z.string()).default(["联系我们", "联系方式", "关于我们", "公司简介", "公司介绍"]),
  respect_robots: z.boolean().default(true),
  screenshot: z
    .object({ min_relevance: z.number().min(0).max(1).default(0.3), max_height_px: z.int().default(12_000), quality: z.int().min(1).max(100).default(75) })
    .prefault({}),
  retry: z.object({ max_attempts: z.int().positive().default(4), base_s: z.int().positive().default(20) }).prefault({}),
  circuit: circuitSchema.prefault({}),
  exclude_domains: z.array(z.string()).default([]),
  directory_domains: z.array(z.string()).default([]),
  strip_query_params: z.array(z.string()).default([]),
  page_kind: pageKindSchema.prefault({}),
  serp_filter: serpFilterSchema.prefault({}),
});

/**
 * 1688 through logged-in browser profiles (ADR 0011). Detection patterns only recognise a login or
 * CAPTCHA page so the work stops and a person takes over (contract 9.4: never bypassed).
 */
const alibaba1688Schema = z
  .object({
    enabled: z.boolean().default(true),
    profiles: z.object({ site: z.literal("alibaba1688").default("alibaba1688"), lease_s: z.int().min(120).default(600) }).loose().prefault({}),
    max_shops_per_query: z.int().min(1).max(100).default(20),
    nexscope: z.object({ enabled: z.boolean().default(true), max_requests_per_run: z.int().min(1).max(100).default(10), max_requests_per_day: z.int().min(1).max(10000).default(50), max_credits_per_run: z.number().min(25).max(10000).default(250), reserve_credits_per_call: z.number().min(25).max(1000).default(25) }).prefault({}),
    company_search: z.object({ enabled: z.boolean().default(true), max_pages: z.int().min(1).max(50).default(10) }).prefault({}),
    page_handling_attempts: z.int().min(1).max(10).default(3),
    active_hours: z.object({ start: z.string(), end: z.string(), tz: z.string() }).nullable().default(null),
    global_rate: rateSchema.default({ per: "60s", count: 20 }),
    delay_s: z.tuple([z.number(), z.number()]).default([8, 25]),
    max_pages_per_hour: z.int().positive().default(120),
    session_check_url: z.url({ protocol: /^https$/ }).default("https://work.1688.com/"),
    login_url: z.url({ protocol: /^https$/ }).default("https://login.1688.com/"),
    session_check_every_min: z.int().positive().default(45),
    human_task_timeout_h: z.number().positive().default(4),
    /** Consecutive CAPTCHAs before a profile rests (cooling_down) for `cooldown_s`. */
    captchas_before_cooldown: z.int().positive().default(2),
    cooldown_s: z.int().positive().default(1_800),
    detect: z
      .object({
        login_url_patterns: z.array(z.string()).default(["login.1688.com", "login.taobao.com", "passport.1688.com", "passport.alibaba.com"]),
        captcha_url_patterns: z.array(z.string()).default(["/punish", "_____tmd_____"]),
        captcha_selectors: z.array(z.string()).default(["#nc_1_n1z", ".nc-container", "#baxia-dialog-content"]),
      })
      .prefault({}),
  })
  .loose();

export type Alibaba1688Config = z.infer<typeof alibaba1688Schema>;

export const sourcesConfigSchema = z
  .object({
    baidu: serpSchema.prefault({}),
    bing_cn: serpSchema.prefault({}),
    /** 百度爱采购 through Bing results limited to b2b.baidu.com: no account, no login. */
    baidu_b2b: serpSchema.prefault({ enabled: false, site_filter: "b2b.baidu.com" }),
    website: websiteSchema.prefault({}),
    alibaba1688: alibaba1688Schema.prefault({}),
    /** Answers to the exact same search kept from earlier runs, used instead of paying again (0 = always search). */
    reuse: z.object({ serp_days: z.int().min(0).max(90).default(0) }).prefault({}),
  })
  .loose();

export type SourcesConfig = z.infer<typeof sourcesConfigSchema>;
export type SerpSourceConfig = z.infer<typeof serpSchema>;
export type WebsiteConfig = z.infer<typeof websiteSchema>;
export const SERP_SOURCES = ["baidu", "bing_cn", "baidu_b2b"] as const;
export type SerpSource = (typeof SERP_SOURCES)[number];

/** Days a stored search answer may be reused for this run: the run's own choice (`criteria.reuse_days`) wins. */
export function serpReuseDays(sources: SourcesConfig, criteria: Readonly<Record<string, unknown>>): number {
  const own = criteria.reuse_days;
  return typeof own === "number" && Number.isInteger(own) && own >= 0 && own <= 90 ? own : sources.reuse.serp_days;
}

/** Token bucket parameters for a `{per, count}` rate. */
export function bucketOf(rate: { per: string; count: number }): { capacity: number; refillPerSec: number } {
  return { capacity: rate.count, refillPerSec: rate.count / durationSeconds(rate.per) };
}
