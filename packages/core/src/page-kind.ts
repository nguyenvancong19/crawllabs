/** Classify editorial/recruitment pages; official brand sites are allowed unless explicitly excluded. */
import { parse } from "node-html-parser";

import type { KeywordsConfig } from "./config.ts";
import { compileRuleRegex } from "./rules.ts";
import type { PageKindConfig } from "./sources-config.ts";

export type PageKind = "editorial" | "recruitment" | "brand_official" | "directory" | "unrelated" | "blocked";

export interface PageKindResult {
  readonly kind: PageKind;
  readonly reason: string;
  /** What gave it away: the title, the URL path or the host. */
  readonly quote: string;
}

export interface PageKindInput {
  readonly url: string;
  readonly title: string | null;
  readonly html: string;
}

const MAX_QUOTE_CHARS = 200;
const COMPANY_PAGE = /有限公司|公司介绍|公司简介|关于我们|联系我们|about us|contact us/iu;

function onHost(host: string, domains: readonly string[]): string | undefined {
  return domains.find((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** JSON-LD `@type`s and `og:type` of the page (one parse). */
function declaredTypes(html: string): { ldTypes: Set<string>; ogType: string | null; heading: string } {
  const root = parse(html);
  const ldTypes = new Set<string>();
  const visit = (data: unknown): void => {
    if (Array.isArray(data)) return data.forEach(visit);
    if (!data || typeof data !== "object") return;
    const obj = data as Record<string, unknown>;
    for (const type of [obj["@type"]].flat()) if (typeof type === "string") ldTypes.add(type);
    visit(obj["@graph"]);
  };
  for (const script of root.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      visit(JSON.parse(script.text));
    } catch {
      // Broken JSON-LD says nothing about the page.
    }
  }
  const ogType = root.querySelector('meta[property="og:type"]')?.getAttribute("content")?.trim().toLowerCase() ?? null;
  const heading = root.querySelector("h1")?.text.trim() ?? "";
  return { ldTypes, ogType, heading };
}

function result(kind: PageKind, reason: string, quote: string): PageKindResult {
  return { kind, reason, quote: quote.slice(0, MAX_QUOTE_CHARS) };
}

/** The kind of a non-supplier page, or null when the page may describe a supplier. */
export function classifyPage(input: PageKindInput, cfg: PageKindConfig, keywords: KeywordsConfig): PageKindResult | null {
  const url = URL.parse(input.url);
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const title = (input.title ?? "").normalize("NFKC");
  const titleLower = title.toLowerCase();

  for (const brand of Object.values(keywords.brands)) {
    const domain = onHost(host, brand.official_domains);
    if (domain && cfg.exclude_brand_official) return result("brand_official", `Trang chính hãng ${brand.name_cn} (${domain})`, host);
  }
  const jobs = onHost(host, cfg.recruitment_hosts);
  if (jobs) return result("recruitment", `Trang tuyển dụng (${jobs})`, host);
  // Job ads only by their title: a supplier's site may well link to its own 人才招聘 page.
  if (compileRuleRegex(cfg.recruitment_title).test(titleLower)) return result("recruitment", "Tiêu đề là tin tuyển dụng", title);
  const publisher = onHost(host, cfg.publisher_hosts);
  if (publisher) return result("editorial", `Trang tin / blog (${publisher})`, host);
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape: match the raw path.
  }
  // A corporate /news/ or /article/ URL alone is not sufficient to reject the company.
  const articlePath = compileRuleRegex(cfg.editorial_path).test(path.toLowerCase());
  if (compileRuleRegex(cfg.editorial_title).test(titleLower)) return result("editorial", "Tiêu đề là bài viết / đánh giá", title);
  const { ldTypes, ogType, heading } = declaredTypes(input.html);
  const article = cfg.jsonld_editorial_types.find((type) => ldTypes.has(type));
  if (article) return result("editorial", `Trang khai báo là ${article}`, title || host);
  if (ogType === "article") return result("editorial", "Trang khai báo og:type=article", title || host);
  // Judged on the title and main heading only: almost every news site's footer says 关于我们 / 联系我们.
  if (articlePath && !COMPANY_PAGE.test(`${title} ${heading}`)) return result("editorial", "Đường dẫn bài viết, không có dấu hiệu website doanh nghiệp", path);
  return null;
}
