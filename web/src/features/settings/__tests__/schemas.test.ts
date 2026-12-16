import { describe, expect, it } from "vitest";

import { apiKeySchema, createUserSchema, llmTestSchema, resetPasswordSchema } from "../schemas";

describe("settings schemas", () => {
  it("requires a valid email and a ≥ 12 character password for new users", () => {
    expect(createUserSchema.safeParse({ email: "a@b.vn", role: "viewer", password: "mat-khau-dai-12" }).success).toBe(true);
    const short = createUserSchema.safeParse({ email: "a@b.vn", role: "viewer", password: "ngan" });
    expect(short.error?.issues[0]?.message).toBe("Mật khẩu tối thiểu 12 ký tự.");
    expect(createUserSchema.safeParse({ email: "nope", role: "viewer", password: "x".repeat(12) }).success).toBe(false);
  });

  it("checks that the reset password confirmation matches", () => {
    const result = resetPasswordSchema.safeParse({ password: "x".repeat(12), confirm: "y".repeat(12) });
    expect(result.error?.issues[0]?.path).toEqual(["confirm"]);
  });

  it("trims API keys and rejects whitespace inside", () => {
    expect(apiKeySchema.parse({ apiKey: "  sk-abcdefgh  " }).apiKey).toBe("sk-abcdefgh");
    expect(apiKeySchema.safeParse({ apiKey: "sk abc defgh" }).success).toBe(false);
  });

  it("accepts realistic model names only", () => {
    expect(llmTestSchema.safeParse({ model: "claude-haiku-4-5" }).success).toBe(true);
    expect(llmTestSchema.safeParse({ model: "gpt 5; rm -rf" }).success).toBe(false);
  });
});
