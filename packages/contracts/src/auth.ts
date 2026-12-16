import { z } from "zod";

import { datetime, input, model, nullableDatetime, Role } from "./common.ts";

export const LoginRequest = input("LoginRequest", {
  email: z.email(),
  password: z.string().min(1).max(256),
});

export const UserOut = model(
  "UserOut",
  z.object({ id: z.int(), email: z.email(), role: Role, is_active: z.boolean(), email_verified: z.boolean().optional(), run_counts: z.record(z.string(), z.int()).optional(), created_at: datetime() }),
);

export const TokenResponse = model(
  "TokenResponse",
  z.object({
    access_token: z.string(),
    token_type: z.string().default("bearer"),
    expires_in: z.int().describe("Số giây còn hiệu lực của access token"),
    user: UserOut,
  }),
);

export const UserCreate = input("UserCreate", {
  email: z.email(),
  password: z.string().min(12).max(256),
  role: Role,
});

export const UserPatch = input("UserPatch", {
  role: Role.nullable().optional(),
  is_active: z.boolean().nullable().optional(),
  password: z.string().min(12).max(256).nullable().optional(),
});

export const ApiKeyCreate = input("ApiKeyCreate", {
  label: z.string().min(1).max(100),
  scopes: z.array(z.string()).default([]),
  expires_at: nullableDatetime().optional(),
});

const apiKeyShape = {
  id: z.int(),
  label: z.string(),
  scopes: z.array(z.string()),
  expires_at: nullableDatetime(),
  last_used_at: nullableDatetime(),
  revoked_at: nullableDatetime(),
  created_at: datetime(),
};

export const ApiKeyOut = model("ApiKeyOut", z.object(apiKeyShape));

export const ApiKeyCreated = model(
  "ApiKeyCreated",
  z.object({ ...apiKeyShape, key: z.string().describe("Chỉ trả về một lần khi tạo") }),
);

export const EventTicket = model("EventTicket", z.object({ ticket: z.string(), expires_at: datetime() }));
