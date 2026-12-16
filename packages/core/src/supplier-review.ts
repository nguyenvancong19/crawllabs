/** Explainable supplier/product screening; missing contact fields never reject a matching supplier. */
import { parse } from "node-html-parser";
import { searchNames } from "./brand-terms.ts";
import type { KeywordsConfig } from "./config.ts";
import { htmlToText } from "./page.ts";
import { relevance } from "./relevance.ts";
import { toSimplified } from "./normalize/text.ts";
import type { WebsiteConfig } from "./sources-config.ts";

const norm = (s: string) => toSimplified(s.normalize("NFKC")).toLowerCase().replace(/\s+/g, " ").trim();
const PRODUCTS = [
  ["son môi", "lipstick", "口红", "唇膏", "唇釉", "唇彩"],
  ["sữa rửa mặt", "kem rửa mặt", "facial cleanser", "洗面奶", "洗面乳", "洁面乳", "洁面膏"],
  ["mặt nạ", "face mask", "facial mask", "面膜"], ["tẩy trang", "makeup remover", "卸妆"],
  ["chống nắng", "sunscreen", "防晒"], ["kem dưỡng", "moisturizer", "面霜", "乳霜"],
  ["áo vest", "suit", "西装", "西服"], ["giày", "shoes", "鞋"], ["mũ", "帽子", "hats"],
];
const MATERIAL = /灌装机|乳化机|均质机|生产设备|原材料|化妆品原料|色粉|颜料|模具|空管|空瓶|包装材料|包材|面料|布料|filling machine|raw materials?|empty bottles?|lipstick molds?|fabric|nguyên liệu|máy làm|vải may/iu;
const BUSINESS = /有限公司|有限责任公司|公司简介|公司介绍|关于我们|联系我们|主营|本厂|本公司|本店|批发|经销|生产厂家|产品中心|manufacturer|wholesale|distributor|about us|contact us|our products/iu;
const DIRECTORY = /企业名录|公司名录|供应商大全|厂家大全|黄页|十大|排行榜|top\s*\d+|business directory|supplier directory/iu;
export interface SupplierIntent { brandKeys: readonly string[]; keywords: readonly string[] }
export interface SupplierReview { status: "accepted" | "pending" | "rejected"; reason: string; quote: string; code: string }

export function productGroups(keywords: readonly string[]): string[][] {
  const groups = PRODUCTS.filter(group => keywords.some(keyword => group.some(term => norm(keyword).includes(norm(term)))));
  return groups.length ? groups.map(group => [...group]) : keywords.map(keyword => [norm(keyword)]).filter(group => group[0]);
}
/** Small offline vocabulary; unfamiliar products stay literal and can use validated LLM variants. */
export function chineseProductTerms(keywords: readonly string[]): string[] {
  return PRODUCTS.filter(group => keywords.some(keyword => group.some(term => norm(keyword).includes(norm(term)))))
    .flatMap(group => group.filter(term => /\p{Script=Han}/u.test(term)).slice(0, 2));
}
/** Apply to AI expansions as well: a synonym may change, the product must remain. */
export function preservesProduct(text: string, keywords: readonly string[]): boolean {
  const groups = productGroups(keywords);
  return !groups.length || groups.some(group => group.some(term => norm(text).includes(norm(term))));
}
export function reviewSupplier(html: string, keywords: KeywordsConfig, intent: SupplierIntent, inherited = false): SupplierReview {
  const { title, text } = htmlToText(html);
  const lines = `${title ?? ""}\n${text}`.split(/[\n。；;！？!?]/).map(line => line.trim()).filter(Boolean);
  const clean = lines.filter(line => !MATERIAL.test(line));
  const brands = intent.brandKeys.flatMap(key => { const b = keywords.brands[key]; return b ? searchNames(b) : [key]; });
  const groups = productGroups(intent.keywords);
  const mentions = (line: string, terms: readonly string[]) => relevance(line, { targetTerms: terms, typeTerms: [], cityTerms: [] }) > 0;
  const brandMatch = !brands.length || clean.some(line => mentions(line, brands));
  const productLine = clean.find(line => groups.length ? groups.some(group => mentions(line, group)) : mentions(line, brands));
  const business = BUSINESS.test(text) || BUSINESS.test(title ?? "");
  const headline = [title ?? "", ...parse(html).querySelectorAll("h1").map(node => node.text)].join(" ");
  if (MATERIAL.test(headline) && preservesProduct(headline, intent.keywords)) return { status: "rejected", code: "WRONG_PRODUCT_FORM", reason: "Tiêu đề giới thiệu máy móc, nguyên liệu hoặc bao bì thay vì thành phẩm", quote: headline.slice(0, 300) };
  if (inherited && business) return { status: "accepted", code: "SUPPLIER_MATCH", reason: "Trang cùng doanh nghiệp đã có bằng chứng sản phẩm phù hợp", quote: (lines.find(line => BUSINESS.test(line)) ?? text).slice(0, 300) };
  if (brandMatch && productLine && business) return { status: "accepted", code: "SUPPLIER_MATCH", reason: "Có bằng chứng sản phẩm/brand và hoạt động doanh nghiệp", quote: productLine.slice(0, 300) };
  if (!productLine && lines.some(line => MATERIAL.test(line) && preservesProduct(line, intent.keywords))) return { status: "rejected", code: "WRONG_PRODUCT_FORM", reason: "Nội dung là máy móc, nguyên liệu hoặc bao bì, không phải thành phẩm cần tìm", quote: (lines.find(line => MATERIAL.test(line)) ?? "").slice(0, 300) };
  return { status: "pending", code: "NEEDS_VERIFICATION", reason: !brandMatch ? "Chưa có bằng chứng brand phù hợp" : !productLine ? "Cần đọc thêm trang sản phẩm để xác minh" : "Có nội dung sản phẩm nhưng chưa xác minh được đây là doanh nghiệp/shop", quote: (productLine ?? title ?? text).slice(0, 300) };
}
export function isDirectoryPage(url: string, title: string | null, cfg: WebsiteConfig): boolean {
  const host = new URL(url).hostname;
  if (host === "b2b.baidu.com") return false;
  return cfg.directory_domains.some(domain => host === domain || host.endsWith(`.${domain}`)) || DIRECTORY.test(title ?? "");
}
/** Directory pages may point to a business, but their own contact information is never the supplier's. */
export function supplierFollowLinks(html: string, url: string, limit: number, directory: boolean): string[] {
  if (limit <= 0) return [];
  const root = parse(html), base = new URL(url), links: string[] = [];
  for (const a of root.querySelectorAll("a[href]")) {
    const label = a.text.trim();
    const matches = directory ? /官网|官方网站|企业网站|公司网站|official website|company website/iu.test(label) : /关于|公司简介|公司介绍|联系我们|联系方式|产品中心|产品展示|产品目录|产品详情|about|contact|products?|catalog/iu.test(label);
    if (!matches) continue;
    try {
      const next = new URL(a.getAttribute("href")!, base);
      if (!/^https?:$/.test(next.protocol) || next.username || next.password) continue;
      if (directory ? next.hostname === base.hostname : next.origin !== base.origin) continue;
      next.hash = "";
      if (next.href !== base.href && !links.includes(next.href)) links.push(next.href);
    } catch { /* invalid link */ }
  }
  if (!directory && base.pathname !== "/") links.push(base.origin + "/");
  return [...new Set(links)].slice(0, limit);
}
