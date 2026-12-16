/**
 * Authentication + RBAC for every non-public operation (SAD 08 §8.2). Runs in `onRequest`, before
 * body validation, so anonymous callers learn nothing about payload rules. The user row is read on
 * every request: a deactivated user or a changed role takes effect immediately, not at token expiry.
 */
import { emailVerified } from "./email-verification.ts";
import { getUser, useApiKey, type Role, type UserRecord } from "@sourcinghub/db";
import type { FastifyRequest, onRequestAsyncHookHandler } from "fastify";

import type { AppContext } from "../context.ts";
import { ApiError } from "../http/errors.ts";
import { sha256Hex } from "./tokens.ts";

const RANK: Readonly<Record<Role, number>> = { viewer: 1, operator: 2, admin: 3 };

export const hasRole = (user: UserRecord, min: Role) => RANK[user.role] >= RANK[min];

/**
 * API keys (n8n, integrations) act with their creator's role but only within their scopes:
 * - `read`: every GET operation and SSE tickets;
 * - `runs:write`: start/stop/recompute runs and request exports.
 * Account, key and secret management is never reachable with a key.
 */
export const API_KEY_SCOPES = ["read", "runs:write"] as const;
const RUN_WRITE_OPERATIONS = new Set(["preview_excel_runs", "create_excel_batch", "create_run", "cancel_run", "recompute_run", "retry_blocked_queries", "create_export"]);

const NEVER_WITH_KEY = new Set(["get_nexscope_credentials", "list_users", "list_api_keys", "list_llm_providers", "list_source_credentials", "get_profile_cookie_summary"]);

function keyAllows(scopes: readonly string[], operationId: string, method: string): boolean {
  if (NEVER_WITH_KEY.has(operationId)) return false;
  if (method === "GET" || operationId === "create_event_ticket") return scopes.includes("read");
  return RUN_WRITE_OPERATIONS.has(operationId) && scopes.includes("runs:write");
}

/** Operations whose `?ticket=` may stand in for the Authorization header (EventSource). */
const TICKET_OPERATIONS = new Set(["stream_events", "stream_run_events"]);

async function principalOf(ctx: AppContext, request: FastifyRequest): Promise<NonNullable<FastifyRequest["principal"]> | null> {
  const header = request.headers.authorization ?? "";
  const [scheme, value] = header.split(" ", 2);
  if (scheme?.toLowerCase() === "bearer" && value) {
    const claims = await ctx.tokens.verify(value);
    const user = claims ? await getUser(ctx.db, claims.userId) : null;
    return user ? { user, via: "jwt" } : null;
  }
  if (scheme?.toLowerCase() === "apikey" && value) {
    const found = await useApiKey(ctx.db, sha256Hex(value));
    if (!found) return null;
    if (!keyAllows(found.scopes, request.routeOptions.config.operationId ?? "", request.method)) {
      throw new ApiError(403, "API key không có phạm vi (scope) cho thao tác này.", "SCOPE_DENIED");
    }
    return { user: found.user, via: "api_key" };
  }
  const ticket = (request.query as { ticket?: unknown } | undefined)?.ticket;
  if (typeof ticket === "string" && TICKET_OPERATIONS.has(request.routeOptions.config.operationId ?? "")) {
    const userId = ctx.tickets.consume(ticket);
    const user = userId === null ? null : await getUser(ctx.db, userId);
    return user ? { user, via: "ticket" } : null;
  }
  return null;
}

const ADMIN_OPERATIONS = new Set([
  "get_me", "get_meta", "list_regions", "create_event_ticket", "stream_events",
  "list_users", "create_user", "update_user",
  "get_active_configs", "list_config_versions", "get_config_version", "validate_config", "create_config_version", "activate_config_version", "get_config_schema",
  "list_browser_profiles", "create_browser_profile", "get_browser_concurrency", "get_browser_profile", "update_browser_profile",
  "run_browser_profile_action", "open_profile_login_session", "get_profile_cookie_summary", "list_browser_hosts", "update_browser_host",
  "get_human_task", "claim_human_task", "release_human_task", "resolve_human_task", "authorize_vnc",
  "list_proxies", "get_website_proxy", "set_website_proxy", "create_proxies_bulk", "update_proxy", "delete_proxy", "probe_proxy", "approve_proxy", "revoke_proxy",
  "list_llm_providers", "put_llm_provider_secret", "test_llm", "get_usage",
  "get_nexscope_credentials", "put_nexscope_credentials", "delete_nexscope_credentials", "list_source_credentials", "put_source_credentials", "list_source_health",
]);

const USER_OPERATIONS = new Set(["get_me", "get_meta", "list_regions", "create_run", "preview_run_keywords", "list_runs", "get_run", "get_run_quality_gate", "list_run_queries", "list_run_snapshots", "create_event_ticket", "stream_events", "stream_run_events", "list_run_suppliers", "get_run_supplier", "get_supplier_history", "list_evidence", "get_evidence", "get_evidence_content", "list_human_tasks", "get_human_task", "claim_human_task", "release_human_task", "resolve_human_task", "upload_reference_list", "list_reference_lists", "list_reference_items"]);

export function authorizer(ctx: AppContext): onRequestAsyncHookHandler {
  return async (request) => {
    const minRole = request.routeOptions.config.minRole;
    if (!minRole || minRole === "public") return;
    const principal = await principalOf(ctx, request);
    // Evidence content may instead carry its own token (signed Excel link, UI <img>/<iframe>);
    // the handler verifies it against the evidence, kind and expiry.
    const tokenOnly = !principal && request.routeOptions.config.operationId === "get_evidence_content" && typeof (request.query as { token?: unknown }).token === "string";
    if (tokenOnly) return;
    if (!principal || !principal.user.isActive) throw new ApiError(401, "Cần đăng nhập.", "UNAUTHENTICATED");
    if (!hasRole(principal.user, minRole)) throw new ApiError(403, "Tài khoản không đủ quyền cho thao tác này.", "FORBIDDEN");
    if (!(await emailVerified(ctx, principal.user.id))) throw new ApiError(403, "Cần xác minh email.", "EMAIL_NOT_VERIFIED");
    const operation = request.routeOptions.config.operationId ?? "";

    const allowed = principal.user.role === "admin" ? ADMIN_OPERATIONS : USER_OPERATIONS;
    if (!allowed.has(operation)) throw new ApiError(403, "Tài khoản không có quyền thực hiện thao tác này.", "FORBIDDEN");
    request.principal = principal;
  };
}

/** The authenticated user (handlers run only after `authorizer`). */
export function currentUser(request: FastifyRequest): UserRecord {
  if (!request.principal) throw new ApiError(401, "Cần đăng nhập.", "UNAUTHENTICATED");
  return request.principal.user;
}

/** Extra check for actions finer than the operation's `x-min-role` (e.g. admin-only config kinds). */
export function requireRole(request: FastifyRequest, min: Role, detail = "Chỉ admin được thực hiện thao tác này."): void {
  if (!hasRole(currentUser(request), min)) throw new ApiError(403, detail, "FORBIDDEN");
}
