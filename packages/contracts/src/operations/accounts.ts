import { z } from "zod";

import { ApiKeyCreate, ApiKeyCreated, ApiKeyOut, LoginRequest, TokenResponse, UserCreate, UserOut, UserPatch } from "../auth.ts";
import { operations } from "../operation.ts";
import { id, pathOf } from "./params.ts";

export const accountOperations = operations("accounts", [
  { operationId: "login", method: "post", path: "/auth/login", minRole: "public", body: LoginRequest, response: TokenResponse },
  { operationId: "refresh_token", method: "post", path: "/auth/refresh", minRole: "public", response: TokenResponse },
  // Public: it only revokes the refresh cookie, which must work after the access token expired.
  { operationId: "logout", method: "post", path: "/auth/logout", minRole: "public", status: 204 },
  { operationId: "get_me", method: "get", path: "/me", minRole: "viewer", response: UserOut },
  { operationId: "list_users", method: "get", path: "/users", minRole: "admin", response: z.array(UserOut) },
  { operationId: "create_user", method: "post", path: "/users", minRole: "admin", status: 201, body: UserCreate, response: UserOut },
  {
    operationId: "update_user",
    method: "patch",
    path: "/users/{user_id}",
    minRole: "admin",
    params: pathOf({ user_id: id() }),
    body: UserPatch,
    response: UserOut,
  },
  { operationId: "list_api_keys", method: "get", path: "/api-keys", minRole: "admin", response: z.array(ApiKeyOut) },
  {
    operationId: "create_api_key",
    method: "post",
    path: "/api-keys",
    minRole: "admin",
    status: 201,
    body: ApiKeyCreate,
    response: ApiKeyCreated,
  },
  {
    operationId: "revoke_api_key",
    method: "delete",
    path: "/api-keys/{key_id}",
    minRole: "admin",
    status: 204,
    params: pathOf({ key_id: id() }),
  },
]);
