/**
 * Search results that are never supplier leads, dropped before anything is fetched (and checked
 * again on the fetched page, since Baidu /link redirects only reveal the real site then).
 * Gambling is always blocked, whatever the configuration says: it must never reach a customer.
 */
import { registrableDomain } from "./normalize/url.ts";
import { compileRuleRegex } from "./rules.ts";
import { relevance, type RelevanceTerms } from "./relevance.ts";
import type { SerpFilterConfig } from "./sources-config.ts";

export type SerpDropReason = "gambling" | `blocked_${string}` | "blocked_title" | "no_chinese" | "no_brand_mention";

export interface SerpCandidate {
  /** Host name of the result (sub-domains matter: tieba.baidu.com, play.google.com). */
  readonly host: string;
  readonly title: string | null;
  readonly snippet: string | null;
}

const GAMBLING = new RegExp(
  [
    "买球", "足球投注", "体育投注", "在线投注", "博彩", "娱乐城", "彩票", "赌场", "赌博", "真人荷官", "百家乐", "老虎机", "棋牌",
    "体育(?:app|平台|官网|下载|直播)", "明升", "江南体育", "开云体育", "乐鱼体育", "半岛体育", "华体会", "必威",
    "bet365", "1xbet", "casino", "sportsbook", "betting",
  ].join("|"),
  "iu",
);
const HAN = /\p{Script=Han}/u;

/** Gambling wording in any text (title, snippet, heading): blocked regardless of configuration. */
export function isGambling(text: string): boolean {
  return GAMBLING.test(text.normalize("NFKC"));
}

/** `interflora.*` matches interflora.com / interflora.co.uk; `apkpure.com` matches itself and sub-domains. */
function onDomain(host: string, entry: string): boolean {
  if (entry.endsWith(".*")) return (registrableDomain(host) ?? host).split(".")[0] === entry.slice(0, -2);
  return host === entry || host.endsWith(`.${entry}`);
}

/** The configured domain group that blocks `host`, if any. */
export function blockedGroup(host: string, cfg: SerpFilterConfig): string | null {
  const name = host.toLowerCase().replace(/^www\./, "");
  for (const [group, domains] of Object.entries(cfg.blocked_domain_groups)) {
    if (domains.some((entry) => onDomain(name, entry.toLowerCase()))) return group;
  }
  return null;
}

/** Why this page or result is not a lead (host and title only, usable after the fetch too). */
export function siteDropReason(host: string, title: string | null, cfg: SerpFilterConfig): SerpDropReason | null {
  if (isGambling(`${host} ${title ?? ""}`)) return "gambling";
  const group = blockedGroup(host, cfg);
  if (group) return `blocked_${group}`;
  if (title && cfg.blocked_title && compileRuleRegex(cfg.blocked_title).test(title.normalize("NFKC").toLowerCase())) return "blocked_title";
  return null;
}

/**
 * Why a SERP result should not be fetched. Results limited to one site (爱采购) skip the language
 * and brand checks: that site lists suppliers and its snippets are product listings.
 */
export function serpDropReason(hit: SerpCandidate, cfg: SerpFilterConfig, terms: RelevanceTerms, siteFiltered: boolean): SerpDropReason | null {
  const text = `${hit.title ?? ""}\n${hit.snippet ?? ""}`;
  if (isGambling(text)) return "gambling";
  const site = siteDropReason(hit.host, hit.title, cfg);
  if (site) return site;
  if (siteFiltered || !text.trim()) return null;
  if (cfg.require_chinese && !HAN.test(text)) return "no_chinese";
  if (cfg.require_brand_mention && relevance(text, terms) === 0) return "no_brand_mention";
  return null;
}
