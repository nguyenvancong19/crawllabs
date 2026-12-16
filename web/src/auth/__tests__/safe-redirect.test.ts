import { describe, expect, it } from "vitest";

import { safeRedirect } from "@/auth/safe-redirect";

describe("safeRedirect", () => {
  it.each([
    ["/runs/12", "/runs/12"],
    ["//evil.example", "/runs"],
    ["https://evil.example", "/runs"],
    ["/\\evil", "/runs"],
    [undefined, "/runs"],
  ])("%s → %s", (input, expected) => {
    expect(safeRedirect(input)).toBe(expected);
  });
});
