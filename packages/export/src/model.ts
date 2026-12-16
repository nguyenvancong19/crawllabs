/** Input of an export: everything read from one snapshot, already joined (no DB access here). */
import type { QualityGate } from "@sourcinghub/core";
import { z } from "zod";

export interface ExportRun {
  readonly id: number;
  readonly label: string;
  readonly status: string;
  readonly brands: readonly string[];
  readonly city: string;
  readonly supplierTypes: readonly string[];
  readonly sources: readonly string[];
  readonly mode: string;
  readonly createdAt: Date;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
  readonly keywordSetSha256: string | null;
  readonly snapshotSeq: number;
  readonly snapshotCreatedAt: Date;
  readonly configVersions: readonly { readonly kind: string; readonly id: number; readonly sha256: string }[];
  readonly llmModels: readonly string[];
  /** The customer's list "Mới" was compared with, or null when the run had none. */
  readonly referenceList?: { readonly label: string; readonly itemCount: number } | null;
}

export interface ExportFlag {
  readonly ruleId: string;
  readonly level: "critical" | "warning" | "check" | "note";
  readonly message: string;
  readonly claimId: number | null;
  readonly computed: Readonly<Record<string, unknown>> | null;
}

export interface ExportSupplier {
  readonly supplierId: number;
  readonly supplierKey: string;
  readonly rank: number | null;
  readonly inShortlist: boolean;
  /** Relative to the run's target area; `outside` suppliers get their own sheet. */
  readonly regionStatus: "match" | "outside" | "unknown";
  readonly isNew: boolean;
  readonly supplierType: string;
  readonly typeReason: string;
  readonly canonical: Readonly<Record<string, unknown>>;
  readonly verification: Readonly<Record<string, string>>;
  readonly flags: readonly ExportFlag[];
  readonly scoreTotal: number;
  readonly breakdown: Readonly<Record<string, { weight: number; s: number; points: number; reason: string } | unknown>>;
  /** Source pages of the supplier, best first. */
  readonly sources: readonly { readonly url: string; readonly evidenceId: number }[];
  /** Lead scoring (v2) only: empty / null when the snapshot was scored the legacy way. */
  readonly businessTags?: readonly string[];
  readonly contacts?: readonly ExportContact[] | null;
  readonly priorityGroup?: string | null;
  readonly followUp?: string | null;
  readonly contactTotal?: number | null;
  readonly contactBreakdown?: Readonly<Record<string, unknown>> | null;
}

/** A contact point as persisted with the snapshot (core `ContactPoint`, snake_case). */
export interface ExportContact {
  readonly kind: string;
  readonly value: string;
  readonly owner: string;
  readonly provenance: string;
  readonly confidence: string;
  readonly sources: readonly { readonly url: string | null; readonly group: string; readonly quote: string; readonly collected_at: string }[];
}

export interface ExportClaim {
  readonly supplierId: number;
  readonly claimId: number;
  readonly field: string;
  readonly value: string;
  readonly quote: string;
  readonly url: string | null;
  readonly evidenceId: number;
  readonly sourceType: string;
  readonly collectedAt: Date;
}

export interface ExportHumanTask {
  readonly id: number;
  readonly kind: string;
  readonly status: string;
  readonly subject: string;
  readonly reason: string | null;
  readonly expiresAt: Date | null;
}

export interface ExportQuery {
  readonly source: string;
  readonly queryText: string;
  readonly lastRanAt: Date | null;
  readonly status: string;
  readonly resultCount: number | null;
  readonly reason: string | null;
  readonly attempts: number;
}

export interface ExportUrl {
  readonly url: string;
  readonly source: string;
  readonly queryText: string | null;
  readonly fetchStatus: string;
  readonly createdSuppliers: readonly string[];
  readonly updatedSuppliers: readonly string[];
}

export interface ExportData {
  /** Pre-delivery checks (core/quality-gate); shown first in the guide sheet. */
  readonly qualityGate?: QualityGate | null;
  readonly run: ExportRun;
  readonly suppliers: readonly ExportSupplier[];
  readonly claims: readonly ExportClaim[];
  readonly humanTasks: readonly ExportHumanTask[];
  readonly queries: readonly ExportQuery[];
  readonly suppliersBySource: Readonly<Record<string, number>>;
  readonly urls: readonly ExportUrl[];
  /** Brand key → display name (雅诗兰黛 / Estée Lauder). */
  readonly brandNames: Readonly<Record<string, string>>;
  /** Risk rule id → description, for the guide sheet. */
  readonly riskRules: Readonly<Record<string, { level: string; message: string }>>;
}

const column = z.object({ field: z.string(), label: z.string(), enabled: z.boolean().default(true), width: z.number().positive().optional(), wrap: z.boolean().default(false) });
const tableColumn = column.omit({ enabled: true });

export const exportConfigSchema = z.object({
  supplier_columns: z.array(column),
  sheets: z.array(
    z.object({
      key: z.enum(["guide", "shortlist", "longlist", "outside", "contacts", "evidence", "risk", "human_tasks", "run_config", "discovery_log"]),
      label: z.string(),
      enabled: z.boolean().default(true),
      tables: z.record(z.string(), z.array(tableColumn)).optional(),
    }),
  ),
  format: z
    .object({
      cjk_font: z.string().default("Microsoft YaHei"),
      evidence_link: z.enum(["ui", "signed"]).default("ui"),
      signed_link_ttl_days: z.int().positive().default(30),
      escape_formulas: z.boolean().default(true),
    })
    .prefault({}),
});

export type ExportConfig = z.infer<typeof exportConfigSchema>;
export type ColumnSpec = z.infer<typeof tableColumn>;
