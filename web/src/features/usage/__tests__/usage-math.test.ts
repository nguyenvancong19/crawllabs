import { describe, expect, it } from "vitest";

import { budgetShare, defaultRange, toApiRange, toDateInput } from "../usage-math";

describe("budgetShare", () => {
  it("splits used and reserved against the limit", () => {
    const share = budgetShare({ limit_usd: 50, used_usd: 20, reserved_usd: 5 });
    expect(share).toMatchObject({ usedPct: 40, reservedPct: 10, remainingUsd: 25, level: "ok" });
  });

  it("warns at 80% including reservations and flags overrun", () => {
    expect(budgetShare({ limit_usd: 50, used_usd: 38, reserved_usd: 2 }).level).toBe("warning");
    const over = budgetShare({ limit_usd: 5, used_usd: 4.5, reserved_usd: 1 });
    expect(over.level).toBe("exceeded");
    expect(over.usedPct + over.reservedPct).toBeLessThanOrEqual(100);
    expect(over.remainingUsd).toBe(0);
  });

  it("handles a zero or invalid limit without dividing by zero", () => {
    expect(budgetShare({ limit_usd: 0, used_usd: 0, reserved_usd: 0 }).level).toBe("ok");
    expect(budgetShare({ limit_usd: 0, used_usd: 1, reserved_usd: 0 }).level).toBe("exceeded");
    expect(budgetShare({ limit_usd: Number.NaN, used_usd: 1, reserved_usd: 0 }).usedPct).toBe(0);
  });
});

describe("date ranges", () => {
  it("defaults to the first of the month through today", () => {
    expect(defaultRange(new Date(2026, 9, 12, 15, 0))).toEqual({ from: "2026-10-01", to: "2026-10-12" });
    expect(toDateInput(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  it("makes `to` exclusive at the next local midnight", () => {
    const range = toApiRange("2026-10-01", "2026-10-12")!;
    expect(new Date(range.from).getTime()).toBe(new Date(2026, 9, 1).getTime());
    expect(new Date(range.to).getTime()).toBe(new Date(2026, 9, 13).getTime());
  });

  it("rejects malformed or reversed ranges", () => {
    expect(toApiRange("2026-10-12", "2026-10-01")).toBeNull();
    expect(toApiRange("12/10/2026", "2026-10-12")).toBeNull();
  });
});
