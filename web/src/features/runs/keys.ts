/**
 * Query keys for runs and their sub-resources. Sub-resources live under ["run", id, ...] so a
 * single prefix invalidates everything belonging to one run (e.g. after a snapshot update).
 */
/** short: shortlist · long: everyone · outside: proven to be outside the run's area. */
export type SupplierList = "short" | "long" | "outside";

export interface SupplierFilters {
  list: SupplierList;
  q?: string;
  type?: string;
  flag_level?: string;
  verification?: string;
  is_new?: boolean;
  group?: string;
  follow_up?: string;
  sort?: string;
  snapshot?: string;
}

export interface QueryLogFilters {
  source?: string;
  status?: string;
}

export const runKeys = {
  lists: () => ["runs", "list"] as const,
  list: (filters: Record<string, unknown>) => ["runs", "list", filters] as const,
  detail: (runId: number) => ["runs", "detail", runId] as const,
  scope: (runId: number) => ["run", runId] as const,
  suppliersRoot: (runId: number) => ["run", runId, "suppliers"] as const,
  suppliers: (runId: number, filters: SupplierFilters) => ["run", runId, "suppliers", filters] as const,
  supplier: (runId: number, supplierId: number) => ["run", runId, "supplier", supplierId] as const,
  queriesRoot: (runId: number) => ["run", runId, "queries"] as const,
  queries: (runId: number, filters: QueryLogFilters) => ["run", runId, "queries", filters] as const,
  snapshots: (runId: number) => ["run", runId, "snapshots"] as const,
  exports: (runId: number) => ["run", runId, "exports"] as const,
  qualityGate: (runId: number) => ["run", runId, "quality-gate"] as const,
};

export const supplierHistoryKey = (supplierId: number) => ["supplier-history", supplierId] as const;
