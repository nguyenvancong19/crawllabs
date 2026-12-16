/** Job identifiers. Fetch jobs carry their egress so each node registers only its own (ADR 0013). */
export const TASKS = {
  keywordWave: "keyword_wave",
  discover: "discover",
  apifyCostSync: "apify_cost_sync",
  discoverApify: "discover_apify",
  discover1688: "discover_1688",
  render: "render",
  upload: "upload",
  runProgress: "run_progress",
  extractFlush: "extract_flush",
  recompute: "recompute",
  finalize: "finalize",
  export: "export",
  uploadSweeper: "upload_sweeper",
  runRecovery: "run_recovery",
  budgetPrune: "budget_prune",
  browserHeartbeat: "browser_heartbeat",
  browserUpkeep: "browser_upkeep",
  profileSessionChecks: "profile_session_checks",
} as const;

export const fetchTask = (egress: string) => `fetch@${egress}`;
