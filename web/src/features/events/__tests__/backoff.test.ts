import { describe, expect, it } from "vitest";

import { backoffDelay, MAX_BACKOFF_MS } from "../backoff";

describe("backoffDelay", () => {
  it("grows 1s → 2s → 5s and caps at 30s", () => {
    expect([0, 1, 2, 3, 4, 5].map(backoffDelay)).toEqual([1_000, 2_000, 5_000, 10_000, 20_000, 30_000]);
    expect(backoffDelay(50)).toBe(MAX_BACKOFF_MS);
  });

  it("treats invalid attempts as the first attempt", () => {
    expect(backoffDelay(-1)).toBe(1_000);
    expect(backoffDelay(Number.NaN)).toBe(1_000);
  });
});
