import { describe, expect, it } from "vitest";

import { ApiError } from "@/api/problem";
import type { HumanTaskItem } from "@/api/types";

import { formatRemaining, isPast } from "../countdown";
import { resolveHint } from "../resolve-hints";
import { sortByExpiry } from "../useHumanTasks";

const NOW = Date.parse("2026-10-12T10:00:00Z");

describe("formatRemaining", () => {
  it.each([
    [null, "không giới hạn"],
    ["2026-10-12T09:59:00Z", "đã hết hạn"],
    ["2026-10-12T10:00:30Z", "còn dưới 1 phút"],
    ["2026-10-12T10:12:59Z", "còn 12 phút"],
    ["2026-10-12T11:00:00Z", "còn 1 giờ"],
    ["2026-10-12T11:05:00Z", "còn 1 giờ 5 phút"],
  ])("%s → %s", (deadline, expected) => {
    expect(formatRemaining(deadline, NOW)).toBe(expected);
  });

  it("isPast only for real past deadlines", () => {
    expect(isPast(null, NOW)).toBe(false);
    expect(isPast("2026-10-12T09:00:00Z", NOW)).toBe(true);
  });
});

describe("resolveHint", () => {
  it("maps each keep-open code to a Vietnamese hint", () => {
    for (const code of ["STILL_ON_LOGIN_PAGE", "CAPTCHA_DETECTED", "SESSION_NOT_CONFIRMED"]) {
      const hint = resolveHint(new ApiError(409, "x", { code, extra: { action: "keep_open" } }));
      expect(hint?.code).toBe(code);
      expect(hint?.description).toMatch(/Đã xong/);
    }
  });

  it("falls back to the API detail for an unknown keep-open code and ignores other errors", () => {
    expect(resolveHint(new ApiError(409, "Đợi trang tải", { code: "NEW_CODE", extra: { action: "keep_open" } }))?.description).toBe("Đợi trang tải");
    expect(resolveHint(new ApiError(409, "Đã đóng", { code: "TASK_CLOSED" }))).toBeNull();
    expect(resolveHint(new ApiError(500, "Lỗi"))).toBeNull();
    expect(resolveHint(new Error("network"))).toBeNull();
  });
});

describe("sortByExpiry", () => {
  const task = (id: number, expires_at: string | null, created_at = "2026-10-12T09:00:00Z") => ({ id, expires_at, created_at }) as HumanTaskItem;

  it("puts the soonest deadline first and tasks without deadline last", () => {
    const sorted = sortByExpiry([task(1, null), task(2, "2026-10-12T12:00:00Z"), task(3, "2026-10-12T10:30:00Z")]);
    expect(sorted.map((t) => t.id)).toEqual([3, 2, 1]);
  });
});
