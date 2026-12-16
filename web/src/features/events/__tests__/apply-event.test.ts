import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import type { QueryLogPage, RunDetail, RunListPage, RunProgress } from "@/api/types";
import { runKeys } from "@/features/runs/keys";
import { RUNS } from "@/mocks/fixtures";

import { applyEvent } from "../apply-event";

const progress: RunProgress = {
  queries: { total: 10, ok: 9, error: 0, blocked: 1, waiting: 0, pending: 0 },
  suppliers: 40, shortlist: 12, snapshot_seq: 4, cost_usd: 1.5,
};

function seeded() {
  const client = new QueryClient();
  const detail = { ...RUNS[0]!, config_versions: {}, criteria: {}, extra_keywords: [], failure_reason: null, reference_list_id: null, sources: [] } as RunDetail;
  client.setQueryData(runKeys.detail(12), detail);
  client.setQueryData(runKeys.list({ includeArchived: false }), { items: RUNS, next_cursor: null, total: RUNS.length } satisfies RunListPage);
  return client;
}

describe("applyEvent", () => {
  it("run.progress patches detail and every list without touching other runs", () => {
    const client = seeded();
    const before = client.getQueryData<RunListPage>(runKeys.list({ includeArchived: false }))!;

    applyEvent(client, { type: "run.progress", run_id: 12, progress });

    expect(client.getQueryData<RunDetail>(runKeys.detail(12))!.progress).toEqual(progress);
    const after = client.getQueryData<RunListPage>(runKeys.list({ includeArchived: false }))!;
    expect(after.items[0]!.progress).toEqual(progress);
    expect(after.items[1]).toBe(before.items[1]);
    expect(before.items[0]!.progress).not.toEqual(progress);
  });

  it("run.status_changed sets status + failure_reason and refetches the detail when terminal", () => {
    const client = seeded();
    const spy = vi.spyOn(client, "invalidateQueries");

    applyEvent(client, { type: "run.status_changed", run_id: 12, status: "failed", progress, failure_reason: "BUDGET_EXCEEDED" });

    const detail = client.getQueryData<RunDetail>(runKeys.detail(12))!;
    expect(detail.status).toBe("failed");
    expect(detail.failure_reason).toBe("BUDGET_EXCEEDED");
    expect(spy).toHaveBeenCalledWith({ queryKey: runKeys.detail(12) });
  });

  it("query.updated patches the matching row inside infinite pages", () => {
    const client = new QueryClient();
    const page: QueryLogPage = {
      items: [{ id: 5, status: "running", reason_code: null, result_count: null, attempts: 1, egress: null, last_ran_at: null, next_attempt_at: null, origin: "kw", query_text: "x", reason_detail: null, source: "baidu" }],
      next_cursor: null, total: 1,
    };
    client.setQueryData<InfiniteData<QueryLogPage>>(runKeys.queries(12, {}), { pages: [page], pageParams: [undefined] });

    applyEvent(client, { type: "query.updated", run_id: 12, query_log_id: 5, source: "baidu", status: "blocked", reason_code: "CAPTCHA", result_count: null });

    const item = client.getQueryData<InfiniteData<QueryLogPage>>(runKeys.queries(12, {}))!.pages[0]!.items[0]!;
    expect(item).toMatchObject({ status: "blocked", reason_code: "CAPTCHA" });
  });

  it("query.updated refreshes 1688 logs so newly skipped URLs appear while the run continues", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    applyEvent(client, { type: "query.updated", run_id: 12, query_log_id: 5, source: "alibaba1688", status: "scheduled", reason_code: "CAPTCHA", result_count: 0 });
    expect(spy).toHaveBeenCalledWith({ queryKey: runKeys.queriesRoot(12) });
    expect(spy).toHaveBeenCalledWith({ queryKey: runKeys.detail(12) });
  });

  it("keeps query reasons, attempts and whole-run counters in sync in the same update", () => {
    const client = seeded();
    const page: QueryLogPage = { items: [{ id: 5, status: "waiting_human", reason_code: "CAPTCHA", reason_detail: "Old CAPTCHA", attempts: 2, result_count: 4, egress: null, last_ran_at: null, next_attempt_at: null, origin: "kw", query_text: "x", source: "alibaba1688" }], next_cursor: null, total: 1 };
    client.setQueryData<InfiniteData<QueryLogPage>>(runKeys.queries(12, {}), { pages: [page], pageParams: [undefined] });
    applyEvent(client, { type: "query.updated", run_id: 12, query_log_id: 5, source: "alibaba1688", status: "ok", reason_code: null, reason_detail: null, attempts: 3, result_count: 4, last_ran_at: "2026-10-16T00:00:00Z", next_attempt_at: null, progress });
    expect(client.getQueryData<InfiniteData<QueryLogPage>>(runKeys.queries(12, {}))!.pages[0]!.items[0]).toMatchObject({ status: "ok", reason_code: null, reason_detail: null, attempts: 3, result_count: 4 });
    expect(client.getQueryData<RunDetail>(runKeys.detail(12))!.progress).toEqual(progress);
    expect(client.getQueryData<RunListPage>(runKeys.list({ includeArchived: false }))!.items[0]!.progress).toEqual(progress);
  });

  it("run.snapshot_updated invalidates suppliers and snapshots of that run", () => {
    const client = seeded();
    const spy = vi.spyOn(client, "invalidateQueries");

    applyEvent(client, { type: "run.snapshot_updated", run_id: 12, seq: 5, trigger: "incremental", counts: { suppliers: 60, shortlist: 25, new: 3, critical: 1 } });

    expect(spy).toHaveBeenCalledWith({ queryKey: runKeys.suppliersRoot(12) });
    expect(spy).toHaveBeenCalledWith({ queryKey: runKeys.snapshots(12) });
    expect(client.getQueryData<RunDetail>(runKeys.detail(12))!.progress.snapshot_seq).toBe(5);
  });

  it("export.ready invalidates exports and returns a download notice", () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");

    const notice = applyEvent(client, { type: "export.ready", run_id: 12, export_id: 3, download_url: "https://s3/x.xlsx" });

    expect(spy).toHaveBeenCalledWith({ queryKey: runKeys.exports(12) });
    expect(notice).toMatchObject({ level: "success", downloadUrl: "https://s3/x.xlsx" });
  });

  it("budget.exceeded produces an error notice", () => {
    const notice = applyEvent(new QueryClient(), { type: "budget.exceeded", scope: "run", service: "dataforseo", limit_usd: 5, used_usd: 5.01 });
    expect(notice?.level).toBe("error");
  });
});
