/** Conservative provenance: match a result card/product, then follow only its seller and that shop's profile. */
import { htmlToText, relevance, searchNames, toSimplified, productGroups, requireTargetCity, assess1688Keyword, includes1688Term, type Search1688Identity, type KeywordsConfig } from "@sourcinghub/core";
import type { Browser1688Page } from "@sourcinghub/infra";

export interface TraceProof { parent_url: string; matched_text: string; shop_origin?: string; brand_status?: "confirmed" | "unverified" }
const normalize = (s: string) => toSimplified(s.normalize("NFKC")).toLowerCase().replace(/\s+/g, " ").trim();
const PRODUCTS = [
  ["son môi", "口红", "唇膏", "唇釉", "唇彩", "lipstick"], ["sữa rửa mặt", "kem rửa mặt", "洗面奶", "洗面乳", "洁面乳", "洁面膏", "facial cleanser"],
  ["mặt nạ", "面膜", "facial mask"], ["tẩy trang", "卸妆", "makeup remover"],
  ["kem chống nắng", "防晒", "sunscreen"], ["kem dưỡng", "面霜", "乳霜", "moisturizer"],
  ["áo vest", "西装", "西服"], ["giày", "鞋", "shoes"],
];
const GENERIC = /批发商|批发|供应链管理|供应链|供应商|供应|货源|厂家直供|工厂|厂家|经销商|代理商|制造商|生产商|贸易|公司|wholesale|supplier|manufacturer/giu;
const WRONG_FORM = /灌装机|乳化机|均质机|生产设备|生产线|原材料|化妆品原料|色粉|颜料|模具|空管|空瓶|包装材料|包材|教程|raw materials?|filling machine|empty bottles?/iu;

export function matches1688Content(text: string, query: string, cfg: KeywordsConfig, brandKeys: readonly string[], extras: readonly string[], mode: "strict" | "candidate" = "strict"): boolean {
  // A manufacturer may mention production machinery elsewhere on its page. Reject the
  // wrong-form sentence, rather than rejecting a valid finished-product listing beside it.
  const content = normalize(text.split(/[\n。；;！？!?|]/).filter(line => !WRONG_FORM.test(line)).join("\n"));
  if (!content) return false;
  const selectedBrands = brandKeys.map(key => {
    const b = cfg.brands[key]; return b ? searchNames(b) : [key];
  }).map(aliases => aliases.map(normalize).filter(Boolean));
  const queryText = normalize(query);
  const queriedBrands = selectedBrands.filter(aliases => aliases.some(alias => queryText.includes(alias)));
  const brands = (queriedBrands.length ? queriedBrands : selectedBrands).flat();
  // Positive brand evidence is required; generic supplier wording alone cannot qualify a result.
  if (mode === "strict" && brands.length && relevance(content, { targetTerms: brands, typeTerms: [], cityTerms: [] }) === 0) return false;
  let groups = PRODUCTS.filter(group => group.some(term => queryText.includes(normalize(term))));
  if (!groups.length) groups = PRODUCTS.filter(group => group.some(term => extras.some(extra => normalize(extra).includes(normalize(term)))));
  if (groups.length) return groups.some(group => group.some(term => content.includes(normalize(term))));
  let focus = queryText;
  const cities = Object.values(cfg.cities).flatMap(city => [city.name_cn, ...city.aliases]);
  for (const term of [...brands, ...cities].map(normalize).filter(Boolean).sort((a, b) => b.length - a.length)) focus = focus.replaceAll(term, " ");
  focus = focus.replace(GENERIC, " ").trim();
  const words = focus.split(/\s+/).filter(word => word.length > 1);
  return words.length ? words.every(word => content.includes(word)) : mode === "strict" && brands.length > 0;
}

export function matchedPageText(page: Browser1688Page): string {
  const html = page.content_html ?? page.html;
  const { title, text } = htmlToText(html);
  if (new URL(page.final_url).hostname === "detail.1688.com") {
    // An offer must match its own headline, even if the shop sells another matching item
    // elsewhere on the page. Missing product identity is not enough to accept an offer.
    const heading = html.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/i)?.[0];
    return heading ? htmlToText(heading).text : title ?? "";
  }
  return `${title ?? ""}\n${text}`;
}

/** A redirect may never silently change the keyword, offer id or supplier being researched. */
function searchKeyword(url: URL): string {
  const raw = url.search.slice(1).split("&").find(pair => pair.startsWith("keywords="))?.slice(9).replace(/\+/g, " ") ?? "";
  try { return decodeURIComponent(raw); } catch {
    // 1688 may canonicalise a UTF-8 request to a GBK search URL.
    const bytes = (raw.match(/%[a-f0-9]{2}|./gi) ?? []).flatMap(token =>
      /^%[a-f0-9]{2}$/i.test(token) ? [parseInt(token.slice(1), 16)] : [...new TextEncoder().encode(token)]);
    return new TextDecoder("gb18030", { fatal: true }).decode(Uint8Array.from(bytes));
  }
}

export function same1688Target(requested: string, finalUrl: string, identity?: Search1688Identity): boolean {
  try {
    const a = new URL(requested), b = new URL(finalUrl);
    if (b.protocol !== "https:" || b.username || b.password || b.port) return false;
    if (a.hostname !== b.hostname) return false;
    if (a.hostname === "s.1688.com") return a.pathname === b.pathname && assess1688Keyword(searchKeyword(a), searchKeyword(b), identity) !== "different"
      && Number(a.searchParams.get("beginPage") ?? 1) === Number(b.searchParams.get("beginPage") ?? 1);
    if (a.hostname === "detail.1688.com") return a.pathname === b.pathname;
    return b.pathname === a.pathname || b.pathname === "/";
  } catch { return false; }
}

export function sellerLinks(page: Browser1688Page): Browser1688Page["links"] {
  const candidates = page.links.filter(link => {
    try {
      const u = new URL(link.url);
      if (!/^[a-z0-9-]+\.1688\.com$/.test(u.hostname) || /^(?:www|s|detail|work|login|passport|member|cbu|sale|search|page|view|m|winport|buy|cart)\./.test(u.hostname)) return false;
    } catch { return false; }
    return link.role !== "other" && (link.role === "seller" || /进入(?:商店|店铺)|店铺首页|旺铺|供应商|公司首页/.test(link.text));
  });
  const hosts = new Set(candidates.flatMap(link => { try { return [new URL(link.url).hostname]; } catch { return []; } }));
  // Conflicting sellers need review; never assign another shop's details to this product.
  return hosts.size === 1 ? candidates : [];
}

/** Frozen per query; only selected brand/product aliases and this run's optional modifiers. */
export function identity1688(query: string, cfg: KeywordsConfig, brandKeys: readonly string[], extras: readonly string[], cityKey: string, types: readonly string[]): Search1688Identity {
  const allBrands = brandKeys.map(key => { const b = cfg.brands[key]; return b ? [b.name_cn, b.name_en, ...b.aliases] : [key]; });
  const brands = allBrands.filter(group => group.some(term => includes1688Term(query, term)));
  const allProducts = productGroups(extras.length ? extras : brandKeys.flatMap(key => cfg.brands[key]?.product_aliases ?? []));
  const products = allProducts.filter(group => group.some(term => includes1688Term(query, term)));
  const city = requireTargetCity(cfg, cityKey);
  const bounded = (groups: string[][], max: number) => groups.slice(0, max).map(group => [...new Set(group.filter(term => term && term.length <= 200))].slice(0, 32)).filter(group => group.length);
  return { brands: bounded(brands.length ? brands : allBrands, 10), products: bounded(products.length ? products : allProducts, 20),
    modifiers: [...new Set([...types.flatMap(type => cfg.supplier_types[type]?.terms ?? []), city.name_cn, ...city.aliases,
      "供应商", "厂家", "工厂", "批发", "批发商", "经销商", "代理商", "贸易", "公司", "供应链", "供应链管理", "货源", "厂家直供"])].slice(0, 100) };
}
