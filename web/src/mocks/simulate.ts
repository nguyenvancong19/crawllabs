import type { RunDetail, SseEventData, SseEventType } from "@/api/types";

import { findRun, replaceRun } from "./db";

let eventSeq = 1_000;

/** Event map for msw's `sse()` — one entry per named event. */
export type MockSseEventMap = { [K in SseEventType]: SseEventData };

export interface MockSseMessage {
  id: string;
  event: SseEventType;
  data: SseEventData;
}

function message(data: SseEventData): MockSseMessage {
  eventSeq += 1;
  return { id: String(eventSeq), event: data.type, data };
}

function advance(run: RunDetail): RunDetail {
  const q = run.progress.queries;
  const step = Math.min(q.pending, 2);
  const blocked = step > 0 && q.ok % 9 === 0 ? 1 : 0;
  const queries = { ...q, pending: q.pending - step, ok: q.ok + step - blocked, blocked: q.blocked + blocked };
  const suppliers = run.progress.suppliers + (step ? 1 : 0);
  return {
    ...run,
    progress: {
      ...run.progress,
      queries,
      suppliers,
      shortlist: Math.min(25, Math.round(suppliers * 0.45)),
      cost_usd: Math.round((run.progress.cost_usd + step * 0.002) * 1000) / 1000,
    },
  };
}

/** Advance a running mock run by one tick and return the SSE messages it produced. */
export function simulateRunTick(runId: number): MockSseMessage[] {
  const run = findRun(runId);
  if (!run || run.status !== "running") return [];
  const next = advance(run);
  const out: MockSseMessage[] = [message({ type: "run.progress", run_id: runId, progress: next.progress })];
  if (next.progress.queries.pending === 0) {
    const seq = (run.progress.snapshot_seq ?? 0) + 1;
    const done: RunDetail = { ...next, status: "completed", finished_at: new Date().toISOString(), progress: { ...next.progress, snapshot_seq: seq } };
    replaceRun(done);
    out.push(message({ type: "run.snapshot_updated", run_id: runId, seq, trigger: "finalize", counts: { suppliers: done.progress.suppliers, shortlist: done.progress.shortlist, new: 3, critical: 1 } }));
    out.push(message({ type: "run.status_changed", run_id: runId, status: "completed", progress: done.progress, failure_reason: null }));
    return out;
  }
  replaceRun(next);
  if (next.progress.suppliers % 5 === 0) {
    const seq = (run.progress.snapshot_seq ?? 0) + 1;
    replaceRun({ ...next, progress: { ...next.progress, snapshot_seq: seq } });
    out.push(message({ type: "run.snapshot_updated", run_id: runId, seq, trigger: "incremental", counts: { suppliers: next.progress.suppliers, shortlist: next.progress.shortlist, new: 1, critical: 0 } }));
  }
  return out;
}
