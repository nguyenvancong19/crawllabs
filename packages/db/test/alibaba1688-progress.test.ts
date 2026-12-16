import { describe, expect, it } from "vitest";
import { summarize1688Work } from "../src/repos/alibaba1688-progress.ts";

const checkpoint = { searched: true, urls: ["a", "b", "c"], index: 1, collected_shops: ["https://shop.1688.com/"] };

describe("whole-run 1688 work", () => {
  it("counts a completed search and each processed URL as part of a still-running keyword", () => {
    expect(summarize1688Work([{ status: "scheduled", checkpoint }])).toEqual({ partial: 0.5, shops: 1 });
    expect(summarize1688Work([{ status: "scheduled", checkpoint: { ...checkpoint, index: 2 } }]).partial).toBe(0.75);
  });

  it("keeps progress unchanged while waiting for a person, including after restart", () => {
    const active = summarize1688Work([{ status: "running", checkpoint }]);
    expect(summarize1688Work([{ status: "waiting_human", checkpoint: JSON.parse(JSON.stringify(checkpoint)) }])).toEqual(active);
  });

  it("adds parallel keywords, deduplicates shops and never double-counts completed queries", () => {
    const rows = ["running", "waiting_human", "ok", "error", "blocked", "skipped"].map(status => ({ status, checkpoint }));
    expect(summarize1688Work(rows)).toEqual({ partial: 1, shops: 1 });
  });

  it("keeps unsearched/captcha search queries at zero and tolerates legacy checkpoints", () => {
    expect(summarize1688Work([{ status: "waiting_human", checkpoint: null }, { status: "scheduled", checkpoint: { urls: ["a"], index: 100 } }])).toEqual({ partial: 0, shops: 0 });
    expect(summarize1688Work([{ status: "scheduled", checkpoint: { ...checkpoint, index: -2 } }]).partial).toBe(0.25);
    expect(summarize1688Work([{ status: "scheduled", checkpoint: { ...checkpoint, index: 100 } }]).partial).toBe(1);
  });
});
