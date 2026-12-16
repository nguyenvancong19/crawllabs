/**
 * Website source (SAD 05 §5.2–5.4): turns one fetched page into evidence files, rule claims,
 * sub-page candidates and the relevance score that gates screenshots. Pure apart from hashing.
 */
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";

import {
  b2bShopClaims, b2bShopId,
  reviewSupplier, isDirectoryPage, type SupplierIntent,
  classifyPage,
  siteDropReason,
  compileRuleRegex,
  extractRuleClaims,
  htmlToText,
  isAboutFakes,
  normalizeClaim,
  pageSignalClaims,
  relevance,
  simhash64,
  siteOf,
  subpageLinks,
  type KeywordsConfig,
  type PageKindResult,
  type SerpFilterConfig,
  type RelevanceTerms,
  type WebsiteConfig,
} from "@sourcinghub/core";
import { classifyResponse, decodeBody, type FetchedPage, type FetchVerdict } from "@sourcinghub/infra";

export interface AnalyzedClaim {
  readonly field: string;
  readonly rawValue: string;
  readonly normValue: string | null;
  readonly attrs: Readonly<Record<string, unknown>>;
  readonly quote: string;
}

export interface AnalyzedPage {
  readonly verdict: FetchVerdict;
  readonly domain: string;
  readonly sha256: string;
  readonly charset: string;
  readonly title: string | null;
  readonly text: string;
  readonly simhash: bigint;
  readonly relevance: number;
  readonly claims: readonly AnalyzedClaim[];
  /** News, job ad or brand site: kept as evidence, but not a supplier page (nothing to extract). */
  readonly kind: PageKindResult | null;
  readonly subpages: readonly string[];
  /** Spool files for the evidence outbox. */
  readonly files: { readonly "page.html.gz": Uint8Array; readonly "text.txt.gz": Uint8Array };
}

export interface AnalyzeOptions {
  readonly config: Pick<WebsiteConfig, "subpage_anchors" | "max_pages_per_domain" | "page_kind" | "directory_domains" | "serp_filter">;
  readonly terms: RelevanceTerms;
  /** Sub-pages are only followed from a site's entry page, not from other sub-pages. */
  readonly followSubpages: boolean;
  /** How many more pages of this domain the run may fetch. */
  readonly remainingPages: number;
  /** Risk keyword patterns (e.g. COUNTERFEIT_KW); each matching line becomes a `risk_keyword` claim. */
  readonly riskPatterns?: readonly string[];
  /** Brands and supplier-type wording: page signals as rule claims (useful without an LLM). */
  readonly keywords?: KeywordsConfig;
  /** Optional positive-only admission: never excludes extracted company facts. */
  readonly candidateIntent?: SupplierIntent;
}

const MAX_QUOTE_CHARS = 200;

/** One claim per (pattern, matching line): the matched word as value, the line as verbatim quote. */
function riskKeywordClaims(text: string, patterns: readonly string[]): AnalyzedClaim[] {
  const claims: AnalyzedClaim[] = [];
  for (const pattern of patterns) {
    const regex = compileRuleRegex(pattern);
    for (const line of text.split("\n")) {
      if (isAboutFakes(line)) continue;
      const value = regex.exec(line)?.[0]?.trim();
      if (!value) continue;
      claims.push({ field: "risk_keyword", rawValue: value, normValue: null, attrs: { pattern }, quote: line.slice(0, MAX_QUOTE_CHARS) });
    }
  }
  return claims;
}

export function pageKindClaim(kind: PageKindResult): AnalyzedClaim {
  return { field: "page_kind", rawValue: kind.kind, normValue: kind.kind, attrs: { reason: kind.reason }, quote: kind.quote };
}

/** A redirect (Baidu /link) may land on a site the search filter would have dropped. */
function blockedPage(url: string, title: string | null, cfg: SerpFilterConfig): PageKindResult | null {
  const reason = siteDropReason(new URL(url).hostname, title, cfg);
  return reason ? { kind: "blocked", reason: `Trang bị chặn (${reason})`, quote: (title ?? url).slice(0, 200) } : null;
}

export function analyzePage(page: FetchedPage, options: AnalyzeOptions): AnalyzedPage {
  const decoded = decodeBody(page.body, page.contentType);
  // PostgreSQL text/jsonb reject NUL and lone surrogates: a hostile page must not make the store fail.
  const html = decoded.text.replaceAll("\0", "").toWellFormed();
  const { charset } = decoded;
  const { title, text } = htmlToText(html);
  const verdict = classifyResponse(page, html);
  const ok = verdict.kind === "ok";
  const kind = ok && options.keywords ? (blockedPage(page.finalUrl, title, options.config.serp_filter) ?? classifyPage({ url: page.finalUrl, title, html }, options.config.page_kind, options.keywords)) : null;
  const supplierPage = ok && !kind;
  const candidate = supplierPage && !b2bShopId(page.finalUrl) && options.keywords && options.candidateIntent && !isDirectoryPage(page.finalUrl, title, options.config as WebsiteConfig)
    ? reviewSupplier(html, options.keywords, options.candidateIntent) : undefined;
  const claims = [
    ...(candidate?.status === "accepted" ? [{ field: "website", rawValue: new URL(page.finalUrl).origin, normValue: new URL(page.finalUrl).origin, attrs: { candidate_only: true }, quote: candidate.quote }] : []),
    ...(kind ? [pageKindClaim(kind)] : []),
    ...(supplierPage
      ? [...extractRuleClaims(html), ...b2bShopClaims(page.finalUrl, html, title)].map((claim) => {
          const normalized = normalizeClaim(claim.field, claim.rawValue, claim.attrs);
          return { field: claim.field, rawValue: claim.rawValue, quote: claim.quote, ...normalized };
        })
      : []),
    ...(ok ? riskKeywordClaims(text, options.riskPatterns ?? []) : []),
    ...(supplierPage && options.keywords ? pageSignalClaims(title, text, options.keywords) : []),
  ];
  const subpages =
    supplierPage && options.followSubpages ? subpageLinks(html, page.finalUrl, options.config.subpage_anchors, Math.max(0, options.remainingPages)) : [];
  return {
    verdict,
    domain: siteOf(page.finalUrl),
    sha256: createHash("sha256").update(page.body).digest("hex"),
    charset,
    title,
    text,
    simhash: simhash64(text),
    relevance: supplierPage ? relevance(`${title ?? ""}\n${text}`, options.terms) : 0,
    claims,
    kind,
    subpages,
    files: { "page.html.gz": gzipSync(page.body), "text.txt.gz": gzipSync(Buffer.from(text, "utf8")) },
  };
}
