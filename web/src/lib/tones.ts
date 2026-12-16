/** Semantic tone → token-backed classes (tokens.css). Every pair is WCAG AA. */
export type Tone =
  | "success" | "strong" | "warning" | "orange" | "danger" | "info" | "neutral" | "teal" | "violet" | "pink"
  | "note" | "new";

export const TONE_CLASS: Record<Tone, string> = {
  success: "bg-[var(--tone-success-bg)] text-[var(--tone-success-fg)]",
  strong: "bg-[var(--tone-strong-bg)] text-[var(--tone-strong-fg)]",
  warning: "bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)]",
  orange: "bg-[var(--tone-orange-bg)] text-[var(--tone-orange-fg)]",
  danger: "bg-[var(--tone-danger-bg)] text-[var(--tone-danger-fg)]",
  info: "bg-[var(--tone-info-bg)] text-[var(--tone-info-fg)]",
  neutral: "bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-fg)]",
  teal: "bg-[var(--tone-teal-bg)] text-[var(--tone-teal-fg)]",
  violet: "bg-[var(--tone-violet-bg)] text-[var(--tone-violet-fg)]",
  pink: "bg-[var(--tone-pink-bg)] text-[var(--tone-pink-fg)]",
  note: "bg-[var(--tone-note-bg)] text-[var(--tone-note-fg)]",
  new: "bg-[var(--tone-new-bg)] text-[var(--tone-new-fg)]",
};

export const RUN_STATUS_TONE: Record<string, Tone> = {
  draft: "neutral", queued: "neutral", running: "info", partial: "teal", completed: "success",
  completed_with_pending: "warning", failed: "danger", cancelled: "neutral",
};

export const RISK_LEVEL_TONE: Record<string, Tone> = { critical: "danger", warning: "warning", check: "info", note: "note" };

/** Lead scoring groups: A reachable and promising … D not a supplier to approach. */
export const PRIORITY_GROUP_TONE: Record<string, Tone> = { A: "success", B: "info", C: "warning", D: "neutral" };

export const FOLLOW_UP_TONE: Record<string, Tone> = { ready: "success", need_contact: "info", need_check: "warning" };

/** Anything but the company's own number needs a look before calling it. */
export const CONTACT_OWNER_TONE: Record<string, Tone> = { company: "success", organizer: "warning", platform: "warning", shared: "orange", listing: "orange" };

export const CONTACT_CONFIDENCE_TONE: Record<string, Tone> = { high: "strong", medium: "success", low: "neutral" };

export const VERIFICATION_TONE: Record<string, Tone> = {
  verified: "strong", cross_checked: "success", unverified: "neutral", conflict: "orange",
};

export const PROFILE_STATUS_TONE: Record<string, Tone> = {
  draft: "neutral", needs_login: "warning", ready: "success", busy: "info", cooling_down: "orange",
  disabled: "neutral", error: "danger",
};

export const QUERY_STATUS_TONE: Record<string, Tone> = {
  pending: "neutral", scheduled: "neutral", running: "info", ok: "success", error: "danger", blocked: "orange",
  waiting_human: "warning", skipped: "note",
};

export const EXPORT_STATUS_TONE: Record<string, Tone> = { pending: "info", ready: "success", failed: "danger" };

export const CIRCUIT_TONE: Record<string, Tone> = { closed: "success", half_open: "warning", open: "danger" };

export const SNAPSHOT_TRIGGER_TONE: Record<string, Tone> = { incremental: "info", recompute: "violet", finalize: "strong" };

export const SUPPLIER_TYPE_TONE: Record<string, Tone> = {
  wholesaler: "teal", distributor: "info", trading: "violet", supply_chain: "pink", oem: "orange", retail: "note",
  brand_owner: "strong", unrelated: "neutral",
};

export const HUMAN_TASK_STATUS_TONE: Record<string, Tone> = {
  open: "warning", claimed: "info", done: "success", expired: "neutral", cancelled: "neutral",
};

export const HOST_STATUS_TONE: Record<string, Tone> = { online: "success", degraded: "warning", offline: "danger" };

export const SLOT_STATE_TONE: Record<string, Tone> = {
  crawling: "info", idle: "neutral", login_needed: "warning", cooling_down: "orange", disabled: "neutral", error: "danger",
};
