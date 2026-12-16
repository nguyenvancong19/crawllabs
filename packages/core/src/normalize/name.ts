/** Company-name canonicalisation used for dedup weak edges (SAD 05 §5.4). */
import { canon } from "./text.ts";

export const LEGAL_SUFFIXES: readonly string[] = [
  "股份有限公司", "有限责任公司", "有限公司", "集团公司", "集团", "公司", "商行", "经营部", "贸易部", "工作室", "店",
  "co.,ltd.", "co.,ltd", "co.ltd", "company", "limited", "ltd.", "ltd", "inc.", "inc",
].sort((a, b) => b.length - a.length);

const HAN = "\\u4e00-\\u9fff";
const BRANCH = /[（(][^（）()]*[)）]/g;
const PLACE_PREFIX = new RegExp(`^(?:[${HAN}]{2,6}?(?:省|自治区))?(?:[${HAN}]{2,6}?市)?`, "u");
const LATIN_NOISE = new RegExp(`[^0-9a-z${HAN}]`, "gu");

/** Bare place names often prefixed without 省/市 (e.g. 广东某某…). Callers pass the cities/provinces from keywords.yaml. */
export const DEFAULT_PLACE_NAMES: readonly string[] = [
  "广东", "广州", "深圳", "上海", "北京", "浙江", "义乌", "杭州", "江苏", "苏州", "福建", "厦门", "香港",
];

export function legalNameNorm(name: string): string {
  return canon(name);
}

function stripSuffixes(value: string): string {
  let current = value;
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of LEGAL_SUFFIXES) {
      if (current.endsWith(suffix) && current.length > suffix.length) {
        current = current.slice(0, -suffix.length);
        changed = true;
      }
    }
  }
  return current;
}

function stripBarePlace(value: string, placeNames: readonly string[]): string {
  const place = [...placeNames].sort((a, b) => b.length - a.length).find((p) => value.startsWith(p));
  return place ? value.slice(place.length) : value;
}

/** Name without branch notes, legal suffixes and leading province/city tokens. */
export function nameCore(name: string, placeNames: readonly string[] = DEFAULT_PLACE_NAMES): string {
  let value = stripSuffixes(canon(name).replace(BRANCH, "").toLowerCase());
  const withoutPlace = stripBarePlace(value.replace(PLACE_PREFIX, ""), placeNames);
  if ([...withoutPlace].length >= 2) value = withoutPlace;
  return value.replace(LATIN_NOISE, "");
}
