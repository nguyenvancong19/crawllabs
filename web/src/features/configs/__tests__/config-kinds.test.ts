import { describe, expect, it } from "vitest";

import { canEditKind, isConfigKind } from "../config-kinds";

describe("canEditKind", () => {
  it("lets operators edit run-level kinds but not admin-only ones", () => {
    expect(canEditKind("operator", "scoring")).toBe(true);
    expect(canEditKind("operator", "budget")).toBe(false);
    expect(canEditKind("operator", "llm")).toBe(false);
  });

  it("lets admins edit everything and viewers nothing", () => {
    expect(canEditKind("admin", "sources")).toBe(true);
    expect(canEditKind("viewer", "keywords")).toBe(false);
    expect(canEditKind(undefined, "keywords")).toBe(false);
  });
});

describe("isConfigKind", () => {
  it("narrows known kinds only", () => {
    expect(isConfigKind("risk")).toBe(true);
    expect(isConfigKind("secrets")).toBe(false);
  });
});
