/**
 * Mainland China administrative regions (province / city / district) and address placement.
 * Ported from crawl-lab china_regions.py: an address is placed by the region names it contains,
 * never by guessing — an ambiguous or unknown place stays `unknown`, never `outside`.
 */
import { REGION_ROWS } from "../data/china-regions-2023.ts";
import { REGION_NAMES_VI } from "../data/region-names-vi.ts";
import { canon } from "./text.ts";

export type RegionLevel = 1 | 2 | 3;

export interface Region {
  readonly code: string;
  readonly name: string;
  readonly level: RegionLevel;
  readonly parent: string | null;
  /**
   * Grouping rows such as 市辖区 (a municipality's districts) and a city's own name repeated as its
   * only "district" (东莞市 → 441900): never matched, never shown.
   */
  readonly placeholder: boolean;
}

export type RegionCheck = "match" | "outside" | "unknown";

const PLACEHOLDERS = new Set(["市辖区", "县", "省直辖县级行政区划", "自治区直辖县级行政区划"]);
const LEVEL_BY_LENGTH: Readonly<Record<number, RegionLevel>> = { 2: 1, 4: 2, 6: 3 };
/** Provinces and cities are also written without their suffix (广东, 广州); county-level cities too (义乌). */
const SHORT_SUFFIX = /(?:省|市|特别行政区|(?:[\p{Script=Han}]{1,6}?族)*自治[区州]|地区|盟)$/u;
const MIN_ALIAS_CHARS = 2;
/** A place name directly followed by a street word is a street (中山路, 中山五路, 广州大道), not the place. */
const STREET_AFTER = /^[一二三四五六七八九十\d]{0,3}[东西南北中]?[一二三四五六七八九十\d]{0,3}(?:大道|大街|马路|路|街|巷|道)/u;

interface Catalog {
  readonly regions: ReadonlyMap<string, Region>;
  readonly children: ReadonlyMap<string, readonly Region[]>;
  /** First character → aliases starting with it, longest first. */
  readonly aliases: ReadonlyMap<string, readonly { readonly text: string; readonly codes: readonly string[] }[]>;
}

let cached: Catalog | null = null;

function parentOf(code: string, known: ReadonlySet<string>): string | null {
  for (let length = code.length - 2; length >= 2; length -= 2) {
    if (known.has(code.slice(0, length))) return code.slice(0, length);
  }
  return null;
}

/** 广东省 → 广东, 广州市 → 广州, 黔西南布依族苗族自治州 → 黔西南; district names are kept. */
export function shortRegionName(name: string): string {
  return name.replace(SHORT_SUFFIX, "") || name;
}

function aliasesOf(region: Region): string[] {
  if (region.placeholder) return [];
  const short = shortRegionName(region.name);
  const shortened = region.level < 3 || region.name.endsWith("市");
  return [...new Set([region.name, ...(shortened ? [short] : [])])].filter((alias) => alias.length >= MIN_ALIAS_CHARS);
}

function buildCatalog(): Catalog {
  const rows = REGION_ROWS.split("\n").map((line) => line.split("\t") as [string, string]);
  const known = new Set(rows.map(([code]) => code));
  const regions = new Map<string, Region>();
  const children = new Map<string, Region[]>();
  const byAlias = new Map<string, string[]>();
  for (const [code, name] of rows) {
    const parent = parentOf(code, known);
    const repeatsParent = parent !== null && regions.get(parent)?.name === name;
    const region: Region = { code, name, level: LEVEL_BY_LENGTH[code.length]!, parent, placeholder: PLACEHOLDERS.has(name) || repeatsParent };
    regions.set(code, region);
    children.set(region.parent ?? "", [...(children.get(region.parent ?? "") ?? []), region]);
    for (const alias of aliasesOf(region)) byAlias.set(alias, [...(byAlias.get(alias) ?? []), code]);
  }
  const aliases = new Map<string, { text: string; codes: string[] }[]>();
  for (const [text, codes] of byAlias) aliases.set(text[0]!, [...(aliases.get(text[0]!) ?? []), { text, codes }]);
  for (const list of aliases.values()) list.sort((a, b) => b.text.length - a.text.length);
  return { regions, children, aliases };
}

function catalog(): Catalog {
  cached ??= buildCatalog();
  return cached;
}

export function getRegion(code: string): Region | null {
  return catalog().regions.get(code) ?? null;
}

/** Direct sub-regions (provinces for `null`), placeholders replaced by their own children. */
export function regionChildren(code: string | null): Region[] {
  const { children } = catalog();
  return (children.get(code ?? "") ?? []).flatMap((child) => (child.placeholder ? (children.get(child.code) ?? []) : [child]));
}

export function regionNameVi(code: string): string | null {
  return REGION_NAMES_VI[code] ?? null;
}

/** Whether a region has sub-regions to pick (Dongguan and Zhongshan have no districts). */
export function hasSubRegions(code: string): boolean {
  return regionChildren(code).length > 0;
}

/** Names from province down to `code`, without placeholders: ["广东省", "广州市", "天河区"]. */
export function regionPath(code: string): string[] {
  const path: string[] = [];
  for (let region = getRegion(code); region; region = region.parent ? getRegion(region.parent) : null) {
    if (!region.placeholder) path.unshift(region.name);
  }
  return path;
}

/** Codes are nested by prefix: 44 ⊃ 4401 ⊃ 440106. */
function related(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

interface Hit {
  readonly start: number;
  readonly end: number;
  readonly codes: readonly string[];
}

function scan(text: string): Hit[] {
  const { aliases } = catalog();
  const hits: Hit[] = [];
  for (let i = 0; i < text.length; i++) {
    for (const alias of aliases.get(text[i]!) ?? []) {
      if (!text.startsWith(alias.text, i)) continue;
      if (STREET_AFTER.test(text.slice(i + alias.text.length))) continue;
      hits.push({ start: i, end: i + alias.text.length, codes: alias.codes });
    }
  }
  // 广州市 also contains 广州: keep only spans no longer span covers.
  return hits.filter((h) => !hits.some((o) => o !== h && o.start <= h.start && h.end <= o.end && o.end - o.start > h.end - h.start));
}

/**
 * The most specific regions an address names, consistent with each other: 天河区 alone is
 * ambiguous only if another 天河区 exists; with 广州市 next to it, only Guangzhou's remains.
 */
export function resolveRegions(address: string): string[] {
  const hits = scan(canon(address));
  const anchors = hits.filter((h) => h.codes.length === 1).map((h) => h.codes[0]!);
  const consistent = (code: string) => anchors.every((anchor) => related(code, anchor));
  const codes = new Set(hits.flatMap((h) => h.codes.filter(consistent)));
  return [...codes].filter((code) => ![...codes].some((other) => other !== code && other.startsWith(code))).sort();
}

/**
 * How many administrative levels (province, city, district) the address itself names, counting only
 * names consistent with each other: 广州市天河区 → 2, 天河区 → 1, 广东省广州市天河区 → 3.
 */
export function namedRegionLevels(address: string): number {
  const hits = scan(canon(address));
  const anchors = hits.filter((h) => h.codes.length === 1).map((h) => h.codes[0]!);
  const levels = new Set<number>();
  for (const hit of hits) {
    const codes = hit.codes.filter((code) => anchors.every((anchor) => related(code, anchor)));
    if (codes.length > 0) levels.add(Math.min(...codes.map((code) => code.length)));
  }
  return levels.size;
}

/**
 * `match` when every place the address names lies inside `target`, `outside` when none does
 * (and none contains it), otherwise `unknown` (nothing found, ambiguous, or less precise than target).
 */
export function checkRegion(address: string, target: string): RegionCheck {
  const codes = resolveRegions(address);
  if (codes.length === 0) return "unknown";
  if (codes.every((code) => code.startsWith(target))) return "match";
  if (codes.every((code) => !related(code, target))) return "outside";
  return "unknown";
}

/** Same verdict for an administrative code (USCC characters 3–8, a code from another source). */
export function checkRegionCode(code: string, target: string): RegionCheck {
  const known = [6, 4, 2].map((length) => code.slice(0, length)).find((prefix) => getRegion(prefix));
  if (!known) return "unknown";
  if (known.startsWith(target)) return "match";
  return related(known, target) ? "unknown" : "outside";
}
