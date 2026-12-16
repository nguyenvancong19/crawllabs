/**
 * Whether extracted text is really an address. A label such as 地址 is often followed by a sentence
 * ("进行就近仓库发货…", "在哪里?怎么联系?") rather than an address: keep only text that names at least
 * two administrative levels and a street, building or number.
 */
import { namedRegionLevels } from "./regions.ts";

const MIN_CHARS = 6;
const MAX_CHARS = 120;
const MIN_LEVELS = 2;
const STREET = /[路街道巷弄号栋幢楼室层]|大厦|广场|园区|工业区|产业园|开发区|商城|市场|镇|村/u;
const NOT_AN_ADDRESS = /[?？!！]|怎么|在哪|哪里|联系我们|发货|欢迎|点击|咨询|热线|请|查看|地图|导航|营业时间|电话/u;

export function isPlausibleAddress(text: string): boolean {
  const value = text.normalize("NFKC").trim();
  if (value.length < MIN_CHARS || value.length > MAX_CHARS) return false;
  if (NOT_AN_ADDRESS.test(value) || !STREET.test(value)) return false;
  return namedRegionLevels(value) >= MIN_LEVELS;
}
