import { describe, expect, it } from "vitest";

import { createProfileSchema, DEFAULT_LIMITS, formToLimits, limitsFormSchema, limitsToForm, normalizeLimits, toCreateBody } from "../schemas";

describe("limits form", () => {
  it("round-trips API limits through the flat form", () => {
    const limits = { pages_per_hour: 90, delay_s: [5, 12] as [number, number], max_shops_per_query: 30, active_hours: { start: "08:00", end: "22:00", tz: "Asia/Shanghai" } };
    expect(formToLimits(limitsToForm(limits))).toEqual(limits);
    expect(formToLimits(DEFAULT_LIMITS).active_hours).toBeNull();
  });

  it("rejects a max delay below the min and bad active hours", () => {
    const result = limitsFormSchema.safeParse({ ...DEFAULT_LIMITS, delay_min: 10, delay_max: 5, active_hours_on: true, active_start: "8h" });
    expect(result.success).toBe(false);
    const paths = result.error?.issues.map((i) => i.path.join("."));
    expect(paths).toEqual(expect.arrayContaining(["delay_max", "active_start"]));
  });

  it("restores the delay tuple from the wire array", () => {
    expect(normalizeLimits({ pages_per_hour: 1, delay_s: [3], max_shops_per_query: 1, active_hours: null }).delay_s).toEqual([3, 25]);
  });
});

describe("create profile", () => {
  const valid = { label: "1688 · phụ C", account_label: "KH-phuC", host_id: "bh-01", locale: "zh-CN", timezone: "Asia/Shanghai", limits: DEFAULT_LIMITS };

  it("builds a 1688 body without any password or fingerprint field", () => {
    const body = toCreateBody(createProfileSchema.parse(valid));
    expect(body).toMatchObject({ site: "alibaba1688", account_label: "KH-phuC", host_id: "bh-01" });
    expect(Object.keys(body).sort()).toEqual(["account_label", "host_id", "label", "limits", "locale", "site", "timezone"]);
  });

  it("refuses something that looks like a password in the account label", () => {
    const result = createProfileSchema.safeParse({ ...valid, account_label: "shop01 password: hunter2" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("Chỉ nhập nhãn để nhận biết, không nhập mật khẩu.");
  });
});
