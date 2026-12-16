import { z } from "zod";

export const MIN_PASSWORD_LENGTH = 12;

const password = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Mật khẩu tối thiểu ${MIN_PASSWORD_LENGTH} ký tự.`)
  .max(200, "Mật khẩu quá dài.");

export const createUserSchema = z.object({
  email: z.email("Email không hợp lệ."),
  role: z.enum(["admin", "operator", "viewer"]),
  password,
});
export type CreateUserValues = z.infer<typeof createUserSchema>;

export const resetPasswordSchema = z
  .object({ password, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "Mật khẩu nhập lại không khớp." });
export type ResetPasswordValues = z.infer<typeof resetPasswordSchema>;

export const apiKeySchema = z.object({
  apiKey: z.string().trim().min(8, "API key quá ngắn.").max(500, "API key quá dài.").regex(/^\S+$/, "API key không được chứa khoảng trắng."),
});
export type ApiKeyValues = z.infer<typeof apiKeySchema>;

export const sourceCredentialSchema = z.object({
  login: z.string().trim().min(1, "Nhập API login.").max(200),
  password: z.string().min(1, "Nhập API password.").max(500),
});
export type SourceCredentialValues = z.infer<typeof sourceCredentialSchema>;

export const llmTestSchema = z.object({
  model: z.string().trim().min(1, "Nhập tên model.").max(120).regex(/^[\w.:/-]+$/, "Tên model chỉ gồm chữ, số và . : / - _"),
});
