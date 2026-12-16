/** Value objects shared by the pure pipeline (SAD 05, schema.sql claim/supplier tables). */

/** Source-group prefixes in canonical-value priority order (SAD 05 §5.5). */
export const GROUP_PRIORITY = ["registry", "site", "1688", "amap", "dir", "social"] as const;

export function groupKind(sourceGroup: string): string {
  return sourceGroup.split(":", 1)[0] ?? sourceGroup;
}

export function groupRank(sourceGroup: string): number {
  const index = (GROUP_PRIORITY as readonly string[]).indexOf(groupKind(sourceGroup));
  return index === -1 ? GROUP_PRIORITY.length : index;
}

export interface Claim {
  readonly id: number;
  readonly evidenceId: number;
  readonly field: string;
  readonly rawValue: string;
  readonly normValue: string | null;
  readonly quote: string;
  readonly sourceType: string;
  readonly sourceGroup: string;
  readonly mentionKey: string;
  /** ISO-8601 timestamp. */
  readonly collectedAt: string;
  readonly url?: string | null;
  readonly attrs?: Readonly<Record<string, unknown>>;
}

export function claimValue(claim: Claim): string {
  return claim.normValue ?? claim.rawValue;
}

/** Calendar date as `YYYY-MM-DD` (no time zone, no clock reads inside core). */
export type IsoDate = string;

export interface RegistryInfo {
  readonly found: boolean;
  readonly uscc?: string | null;
  readonly legalName?: string | null;
  readonly regStatus?: string | null;
  readonly foundedDate?: IsoDate | null;
  readonly businessScope?: string | null;
  readonly registeredAddress?: string | null;
}

export interface ReferenceItem {
  readonly kind: "name" | "shop" | "domain" | "phone" | "wechat" | "uscc";
  readonly normValue: string;
}

export interface LlmTypeSuggestion {
  readonly label: string;
  readonly reason: string;
}

const DAY_MS = 86_400_000;

export function daysBetween(from: IsoDate, to: IsoDate): number {
  return (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS;
}
