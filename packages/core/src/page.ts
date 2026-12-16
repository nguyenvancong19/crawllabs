/**
 * Website page helpers (SAD 05 §5.2, §5.4): plain text for relevance and evidence, sub-page links
 * (联系我们, 关于我们…) on the same site, and a 64-bit simhash that groups copied directory pages.
 */
import { parse } from "node-html-parser";

import { normalizeUrl, registrableDomain } from "./normalize/url.ts";
import { canon } from "./normalize/text.ts";

const NOISE = "script, style, noscript, template, svg";

/** Registrable domain, or the bare host for IPs and hosts outside the public suffix list. */
export function siteOf(url: string | URL): string {
  const host = (typeof url === "string" ? new URL(url) : url).hostname.toLowerCase();
  return registrableDomain(host) ?? host;
}

export interface PageText {
  readonly title: string | null;
  readonly text: string;
}

export function htmlToText(html: string): PageText {
  const root = parse(html);
  const title = root.querySelector("title")?.text.trim() || null;
  for (const node of root.querySelectorAll(NOISE)) node.remove();
  const body = root.querySelector("body") ?? root;
  const text = body.structuredText
    .split("\n")
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter(Boolean)
    .join("\n");
  return { title, text };
}

/** Same-site links whose anchor text contains a sub-page word, normalised, at most `limit`. */
export function subpageLinks(html: string, pageUrl: string, anchors: readonly string[], limit: number): string[] {
  if (limit <= 0) return [];
  const base = new URL(pageUrl);
  const site = siteOf(base);
  const self = normalizeUrl(pageUrl);
  const out: string[] = [];
  for (const link of parse(html).querySelectorAll("a[href]")) {
    const label = link.text.replace(/\s+/gu, "");
    if (!anchors.some((word) => label.includes(word))) continue;
    let url: URL;
    try {
      url = new URL(link.getAttribute("href") ?? "", base);
    } catch {
      continue;
    }
    if ((url.protocol !== "http:" && url.protocol !== "https:") || siteOf(url) !== site) continue;
    const normalized = normalizeUrl(url.href);
    if (normalized === self || out.includes(normalized)) continue;
    out.push(normalized);
    if (out.length >= limit) break;
  }
  return out;
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK = (1n << 64n) - 1n;

function fnv1a64(text: string): bigint {
  let hash = FNV_OFFSET;
  for (const byte of Buffer.from(text, "utf8")) hash = ((hash ^ BigInt(byte)) * FNV_PRIME) & MASK;
  return hash;
}

/** Simhash over character 3-grams of the canonical text, as a signed 64-bit value (PostgreSQL bigint). */
export function simhash64(text: string): bigint {
  const chars = [...canon(text)];
  if (chars.length === 0) return 0n;
  const weights = new Array<number>(64).fill(0);
  const grams = chars.length < 3 ? [chars.join("")] : chars.slice(0, -2).map((_, i) => chars.slice(i, i + 3).join(""));
  for (const gram of grams) {
    const hash = fnv1a64(gram);
    for (let bit = 0; bit < 64; bit++) weights[bit]! += (hash >> BigInt(bit)) & 1n ? 1 : -1;
  }
  let value = 0n;
  weights.forEach((weight, bit) => {
    if (weight > 0) value |= 1n << BigInt(bit);
  });
  return BigInt.asIntN(64, value);
}

export function hammingDistance(a: bigint, b: bigint): number {
  let diff = BigInt.asUintN(64, a ^ b);
  let count = 0;
  while (diff) {
    count += Number(diff & 1n);
    diff >>= 1n;
  }
  return count;
}
