/** Browser profiles, proxies and hosts (ADR 0011). No fingerprint/anti-detect endpoints (ADR 0012). */
import { z } from "zod";

import {
  BrowserHostOut,
  BrowserHostPatch,
  BrowserProfileCreate,
  BrowserProfileDetail,
  BrowserProfileListItem,
  BrowserProfilePatch,
  ConcurrencySlot,
  CookieSummary,
  ProxyApprove,
  ProxyBulkCreate,
  ProxyBulkResult,
  ProxyOut,
  ProxyPatch,
  WebsiteProxyOut,
  WebsiteProxyPut,
} from "../browser.ts";
import { Accepted, ProfileStatus } from "../common.ts";
import { operations } from "../operation.ts";
import { VncClaim } from "../work.ts";
import { id, pathOf } from "./params.ts";

export const PROFILE_ACTIONS = ["start", "stop", "check-session", "enable", "disable", "backup"] as const;
/** Actions an operator may not trigger; published as `x-admin-actions` for the UI. */
export const ADMIN_PROFILE_ACTIONS = ["backup", "disable", "enable", "start", "stop"] as const;

const profilePath = pathOf({ profile_id: id() });
const proxyPath = pathOf({ proxy_id: id() });

export const browserOperations = operations("browser", [
  {
    operationId: "list_browser_profiles",
    method: "get",
    path: "/browser-profiles",
    minRole: "operator",
    query: z.object({ site: z.string().optional(), status: ProfileStatus.optional(), host_id: z.string().optional() }),
    response: z.array(BrowserProfileListItem),
  },
  {
    operationId: "create_browser_profile",
    method: "post",
    path: "/browser-profiles",
    minRole: "admin",
    status: 201,
    body: BrowserProfileCreate,
    response: BrowserProfileDetail,
  },
  {
    operationId: "get_browser_concurrency",
    method: "get",
    path: "/browser-profiles/concurrency",
    minRole: "operator",
    response: z.array(ConcurrencySlot),
  },
  {
    operationId: "get_browser_profile",
    method: "get",
    path: "/browser-profiles/{profile_id}",
    minRole: "operator",
    params: profilePath,
    response: BrowserProfileDetail,
  },
  {
    operationId: "update_browser_profile",
    method: "patch",
    path: "/browser-profiles/{profile_id}",
    minRole: "admin",
    params: profilePath,
    body: BrowserProfilePatch,
    response: BrowserProfileDetail,
  },
  {
    operationId: "run_browser_profile_action",
    method: "post",
    path: "/browser-profiles/{profile_id}/{action}",
    minRole: "operator",
    status: 202,
    params: pathOf({ profile_id: id(), action: z.enum(PROFILE_ACTIONS) }),
    response: Accepted,
    extensions: { "x-admin-actions": [...ADMIN_PROFILE_ACTIONS] },
  },
  {
    operationId: "open_profile_login_session",
    method: "post",
    path: "/browser-profiles/{profile_id}/login-session",
    minRole: "operator",
    params: profilePath,
    response: VncClaim,
  },
  {
    operationId: "get_profile_cookie_summary",
    method: "get",
    path: "/browser-profiles/{profile_id}/cookies/summary",
    minRole: "admin",
    params: profilePath,
    response: CookieSummary,
  },
  { operationId: "list_proxies", method: "get", path: "/proxies", minRole: "admin", response: z.array(ProxyOut) },
  { operationId: "get_website_proxy", method: "get", path: "/proxies/website", minRole: "admin", response: WebsiteProxyOut },
  {
    operationId: "set_website_proxy",
    method: "put",
    path: "/proxies/website",
    minRole: "admin",
    body: WebsiteProxyPut,
    response: WebsiteProxyOut,
    responseNotes: { 409: "Proxy chưa được Bên A duyệt / chưa bật" },
  },
  {
    operationId: "create_proxies_bulk",
    method: "post",
    path: "/proxies/bulk",
    minRole: "admin",
    status: 201,
    body: ProxyBulkCreate,
    response: ProxyBulkResult,
  },
  {
    operationId: "update_proxy",
    method: "patch",
    path: "/proxies/{proxy_id}",
    minRole: "admin",
    params: proxyPath,
    body: ProxyPatch,
    response: ProxyOut,
  },
  {
    operationId: "delete_proxy",
    method: "delete",
    path: "/proxies/{proxy_id}",
    minRole: "admin",
    status: 204,
    params: proxyPath,
  },
  {
    operationId: "probe_proxy",
    method: "post",
    path: "/proxies/{proxy_id}/probe",
    minRole: "admin",
    status: 202,
    params: proxyPath,
    response: Accepted,
  },
  {
    operationId: "approve_proxy",
    method: "post",
    path: "/proxies/{proxy_id}/approve",
    minRole: "admin",
    params: proxyPath,
    body: ProxyApprove,
    response: ProxyOut,
  },
  {
    operationId: "revoke_proxy",
    method: "post",
    path: "/proxies/{proxy_id}/revoke",
    minRole: "admin",
    params: proxyPath,
    response: ProxyOut,
  },
  {
    operationId: "list_browser_hosts",
    method: "get",
    path: "/browser-hosts",
    minRole: "admin",
    response: z.array(BrowserHostOut),
  },
  {
    operationId: "update_browser_host",
    method: "patch",
    path: "/browser-hosts/{host_id}",
    minRole: "admin",
    params: pathOf({ host_id: z.string() }),
    body: BrowserHostPatch,
    response: BrowserHostOut,
  },
]);
