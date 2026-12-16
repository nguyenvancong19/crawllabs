import createClient, { type Middleware } from "openapi-fetch";

import { tokenStore } from "@/auth/token-store";

import type { paths } from "./schema";

const PUBLIC_PATHS = new Set(["/api/v1/auth/login", "/api/v1/auth/refresh", "/api/v1/health"]);
const retryable = new Map<string, Request>();

/** Attaches the bearer token and retries once after a successful refresh on 401. */
const authMiddleware: Middleware = {
  onRequest({ request, schemaPath, id }) {
    if (PUBLIC_PATHS.has(schemaPath)) return request;
    const token = tokenStore.accessToken;
    if (token) request.headers.set("Authorization", `Bearer ${token}`);
    retryable.set(id, request.clone());
    return request;
  },
  async onResponse({ response, id }) {
    const original = retryable.get(id);
    retryable.delete(id);
    if (response.status !== 401 || !original) return response;
    const session = await tokenStore.refresh();
    if (!session) return response;
    original.headers.set("Authorization", `Bearer ${session.accessToken}`);
    return globalThis.fetch(original);
  },
  onError({ id }) {
    retryable.delete(id);
  },
};

// Paths in the OpenAPI document already include the `/api/v1` prefix.
export const api = createClient<paths>({
  baseUrl: globalThis.location?.origin ?? "",
  // Resolve fetch per call so test/mocking layers that patch it later are honoured.
  fetch: (request) => globalThis.fetch(request),
});
api.use(authMiddleware);
