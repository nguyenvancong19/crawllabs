/**
 * Lightweight Chinese address splitting into province/city/district (SAD 05 §5.4).
 * No gazetteer: good enough for dedup keys and city matching; unknown parts stay null.
 */
import { canon } from "./text.ts";

const MUNICIPALITIES = new Set(["北京", "上海", "天津", "重庆"]);
const HAN = "\\u4e00-\\u9fff";
const PROVINCE = new RegExp(`^(?<name>[${HAN}]{2,7}?)(?:省|自治区|特别行政区)`, "u");
const CITY = new RegExp(`^(?<name>[${HAN}]{2,7}?)(?:市|自治州|地区|盟)`, "u");
const DISTRICT = new RegExp(`^(?<name>[${HAN}]{1,7}?)(?:区|县|旗)`, "u");

export interface AddressParts {
  readonly province: string | null;
  readonly city: string | null;
  readonly district: string | null;
  readonly rest: string;
}

export function addressKey(parts: AddressParts): string {
  return [parts.province ?? "", parts.city ?? "", parts.district ?? "", parts.rest].join("|");
}

function take(pattern: RegExp, text: string): [string | null, string] {
  const match = pattern.exec(text);
  if (!match?.groups) return [null, text];
  return [match.groups.name ?? null, text.slice(match[0].length)];
}

export function parseAddress(raw: string): AddressParts {
  let text = canon(raw);
  let province: string | null;
  let city: string | null;
  [province, text] = take(PROVINCE, text);
  [city, text] = take(CITY, text);
  if (city && MUNICIPALITIES.has(city) && province === null) province = city;
  const [district, rest] = take(DISTRICT, text);
  if (city === null && province && MUNICIPALITIES.has(province)) city = province;
  return { province, city, district, rest };
}
