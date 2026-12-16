/**
 * When a run is done and how it ends (SAD 04 §4.1). Idle = no query still pending/scheduled/running,
 * no page waiting for its fetch, no page waiting for extraction, no open human task.
 */
export interface PipelineState {
  readonly queriesActive: number;
  readonly queriesWaitingHuman: number;
  readonly queriesBlocked: number;
  readonly queriesSkippedBudget: number;
  /** Pages left without LLM extraction because the LLM budget ran out. */
  readonly extractSkippedBudget: number;
  readonly hitsPending: number;
  readonly extractPending: number;
  readonly openHumanTasks: number;
}

export function isPipelineIdle(state: PipelineState): boolean {
  return state.queriesActive === 0 && state.queriesWaitingHuman === 0 && state.hitsPending === 0 && state.extractPending === 0 && state.openHumanTasks === 0;
}

/** `completed_with_pending` when some sources could not be fully covered (blocked, expired human tasks, budget). */
export function finalRunStatus(state: PipelineState): "completed" | "completed_with_pending" {
  return state.queriesBlocked > 0 || state.queriesSkippedBudget > 0 || state.extractSkippedBudget > 0 ? "completed_with_pending" : "completed";
}
