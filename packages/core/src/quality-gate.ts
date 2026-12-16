/**
 * Checks a result must pass before it goes to the customer: enough relevant suppliers in the
 * Longlist, enough Shortlist suppliers inside the target area, and not a single junk row
 * (gambling, apps/games, job boards, flower shops…). Pure: callers pass the snapshot rows.
 */
import { isGambling, siteDropReason } from "./serp-filter.ts";
import type { SerpFilterConfig } from "./sources-config.ts";

export interface GateSupplier {
  readonly name: string;
  readonly supplierType: string;
  readonly inShortlist: boolean;
  readonly regionStatus: "match" | "outside" | "unknown";
  readonly critical: boolean;
  /** Pages the supplier's facts came from. */
  readonly urls: readonly string[];
}

export interface GateThresholds {
  readonly relevantShare: number;
  readonly shortlistInArea: number;
  /** Below this many Shortlist suppliers inside the area, sending is blocked, not just warned. */
  readonly shortlistInAreaBlock: number;
}

export const DEFAULT_GATE: GateThresholds = { relevantShare: 0.7, shortlistInArea: 10, shortlistInAreaBlock: 5 };

export type GateVerdict = "pass" | "warn" | "block";

export interface QualityGate {
  readonly verdict: GateVerdict;
  readonly longlist: number;
  readonly relevant: number;
  readonly relevantShare: number;
  readonly shortlistInArea: number;
  readonly junk: readonly { readonly name: string; readonly reason: string }[];
  readonly reasons: readonly string[];
}

const NOT_SUPPLIER_TYPES: ReadonlySet<string> = new Set(["unrelated", "brand_owner"]);

/** Junk: a gambling name, or every page the supplier was found on is a blocked kind of site. */
function junkReason(s: GateSupplier, cfg: SerpFilterConfig): string | null {
  if (isGambling(s.name)) return "gambling";
  const reasons = s.urls.map((url) => {
    const host = URL.parse(url)?.hostname;
    return host ? siteDropReason(host, null, cfg) : null;
  });
  // A real company also mentioned on a job board keeps its own pages: not junk.
  return reasons.length > 0 && reasons.every(Boolean) ? reasons[0]! : null;
}

export function qualityGate(suppliers: readonly GateSupplier[], cfg: SerpFilterConfig, thresholds: GateThresholds = DEFAULT_GATE): QualityGate {
  const junk = suppliers.flatMap((s) => {
    const reason = junkReason(s, cfg);
    return reason ? [{ name: s.name, reason }] : [];
  });
  const junkNames = new Set(junk.map((j) => j.name));
  const longlist = suppliers.filter((s) => s.regionStatus !== "outside");
  const relevant = longlist.filter((s) => !NOT_SUPPLIER_TYPES.has(s.supplierType) && !s.critical && !junkNames.has(s.name)).length;
  const relevantShare = longlist.length === 0 ? 0 : relevant / longlist.length;
  const shortlistInArea = suppliers.filter((s) => s.inShortlist && s.regionStatus === "match").length;

  const reasons: string[] = [];
  if (junk.length > 0) reasons.push(`${junk.length} dòng rác (cá cược, app/game, tuyển dụng…) — phải loại trước khi gửi`);
  if (shortlistInArea < thresholds.shortlistInArea) reasons.push(`Shortlist trong khu vực có ${shortlistInArea} dòng (cần ≥ ${thresholds.shortlistInArea})`);
  if (relevantShare < thresholds.relevantShare) reasons.push(`Longlist liên quan ${Math.round(relevantShare * 100)}% (cần ≥ ${Math.round(thresholds.relevantShare * 100)}%)`);
  const blocked = junk.length > 0 || shortlistInArea < thresholds.shortlistInAreaBlock;
  const verdict: GateVerdict = blocked ? "block" : reasons.length > 0 ? "warn" : "pass";
  return { verdict, longlist: longlist.length, relevant, relevantShare, shortlistInArea, junk, reasons };
}
