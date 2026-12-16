import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RunProgress } from "@/api/types";
import { RunProgressPanel } from "../detail/RunProgressPanel";

vi.mock("@/meta/useMeta", () => ({ useMeta: () => ({ data: undefined }) }));

const progress: RunProgress = {
  queries: { total: 4, ok: 1, error: 0, blocked: 0, waiting: 1, pending: 0, running: 1, skipped: 1, partial: 0.5 },
  suppliers: 5, shortlist: 2, cost_usd: 0, snapshot_seq: 1,
  alibaba1688: { total_urls: 8, processed_urls: 3, fetched_urls: 2, skipped_urls: 1, error_urls: 0, shops: 2 },
};

describe("whole-run query progress", () => {
  it("uses one bar for all queries and shows only concluded queries despite partial 1688 work", () => {
    render(<RunProgressPanel progress={progress} />);
    const bar = screen.getByRole("progressbar", { name: "Tiến độ truy vấn toàn bộ lần chạy" });
    expect(bar).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText(/2\/4 truy vấn đã kết thúc/)).toBeInTheDocument();
    expect(screen.getByText(/1688: 3\/8 URL đã xử lý/)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("1 truy vấn chờ bạn");
  });

  it("keeps the same percentage while waiting and does not count an unfinished keyword as successful", () => {
    const view = render(<RunProgressPanel progress={progress} />);
    view.rerender(<RunProgressPanel progress={{ ...progress, queries: { ...progress.queries, waiting: 2, running: 0 } }} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    view.rerender(<RunProgressPanel progress={{ ...progress, queries: { ...progress.queries, partial: 0.75 } }} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
  });

  it("reaches 100 when every query has concluded, including errors and skips", () => {
    render(<RunProgressPanel progress={{ ...progress, queries: { total: 4, ok: 1, error: 1, blocked: 1, skipped: 1, pending: 0, waiting: 0 } }} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });
});

it("shows raw SERP usage separately from suppliers and shortlist", () => {
  render(<RunProgressPanel progress={{ ...progress, serp: { raw_urls: 100, max_raw_urls: 700, kept_urls: 60, duplicate_urls: 10, excluded_urls: 30, received_urls: 105 } }} />);
  expect(screen.getByText("100/700")).toBeInTheDocument();
  expect(screen.getByText(/API trả 105 URL/)).toHaveTextContent("60 URL mới");
  expect(screen.getByText(/API trả 105 URL/)).toHaveTextContent("10 trùng");
});

it("does not describe a run with finished queries and pending extraction as fully complete", () => {
  render(<RunProgressPanel runStatus="running" isExcelBatch progress={{ ...progress,
    queries: { total: 36, ok: 11, skipped: 25, error: 0, blocked: 0, waiting: 0, pending: 0 },
    pipeline: { total_urls: 260, pending_urls: 20, fetched_urls: 200, blocked_urls: 10, error_urls: 10, skipped_urls: 20, extract_pending: 17, human_pending: 0 },
  }} />);
  expect(screen.getByRole("status")).toHaveTextContent("Lần chạy còn đọc URL");
  expect(screen.getByRole("status")).toHaveTextContent("nhường lượt tìm kiếm");
  expect(screen.getByText(/17 trang chờ trích xuất/)).toBeInTheDocument();
  expect(screen.getByText(/20 chờ đọc/)).toBeInTheDocument();
});

it("uses unique admitted URLs for the goal even when the API returns many duplicates", () => {
  render(<RunProgressPanel progress={{ ...progress, serp: { quota_basis: "unique", raw_urls: 300, max_raw_urls: 300, kept_urls: 1, duplicate_urls: 299, excluded_urls: 0, received_urls: 300 } }} />);
  expect(screen.getByText("1/300")).toBeInTheDocument();
  expect(screen.queryByText("300/300")).not.toBeInTheDocument();
  expect(screen.getByText(/URL trùng và URL loại trước crawl không chiếm mục tiêu/)).toBeInTheDocument();
});

it("shows how many queries reused earlier searches and what that saved", () => {
  render(<RunProgressPanel progress={{ ...progress, cost_usd: 0.02, reused_queries: 12, saved_usd: 0.072 }} />);
  expect(screen.getByText(/dùng lại 12 truy vấn · tiết kiệm ~/)).toBeInTheDocument();
});
