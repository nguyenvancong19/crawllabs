/** Text canonicalisation shared by quote checks, dedup and matching (SAD 05 §5.3). */
import * as OpenCC from "opencc-js";

const ZERO_WIDTH = new RegExp("[\\u200b-\\u200f\\u2028-\\u202f\\u2060-\\u206f\\ufeff]", "gu");
const WHITESPACE = /\s+/gu;
const t2s = OpenCC.Converter({ from: "t", to: "cn" });

export function toSimplified(text: string): string {
  return t2s(text);
}

/** NFKC + traditional→simplified, with every whitespace and zero-width character removed. */
export function canon(text: string): string {
  const normalized = text.normalize("NFKC").replace(ZERO_WIDTH, "");
  return toSimplified(normalized).replace(WHITESPACE, "");
}

/** NFKC with whitespace runs collapsed to a single space (keeps Latin word boundaries). */
export function squash(text: string): string {
  return text.normalize("NFKC").replace(ZERO_WIDTH, "").replace(WHITESPACE, " ").trim();
}
