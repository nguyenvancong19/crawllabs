import { http, HttpResponse } from "msw";

import { resetMockDb } from "./db";
import { META, MOCK_PASSWORD, USERS, tokenFor } from "./fixtures";
import { adminHandlers } from "./handlers-admin";
import { browserHandlers } from "./handlers-browser";
import { evidenceHandlers } from "./handlers-evidence";
import { humanTaskHandlers } from "./handlers-human-tasks";
import { proxyHandlers } from "./handlers-proxies";
import { referenceHandlers } from "./handlers-reference";
import { runsHandlers, sseHandlers } from "./handlers-runs";
import { problem } from "./problem";

const API = "/api/v1";
const SESSION_KEY = "mock-session-user";

/** Stands in for the HttpOnly refresh cookie: survives a page reload in the dev browser. */
const session = {
  get(): string | null {
    try {
      return globalThis.sessionStorage?.getItem(SESSION_KEY) ?? null;
    } catch {
      return null;
    }
  },
  set(email: string | null): void {
    try {
      if (email) globalThis.sessionStorage?.setItem(SESSION_KEY, email);
      else globalThis.sessionStorage?.removeItem(SESSION_KEY);
    } catch {
      // storage unavailable (private mode): the session simply does not survive reloads
    }
  },
};

const sessionUser = () => {
  const email = session.get();
  return email ? USERS[email] : undefined;
};

export function resetMockSession(): void {
  session.set(null);
  resetMockDb();
}

const authHandlers = [
  http.post(`${API}/auth/login`, async ({ request }) => {
    const body = (await request.json()) as { email: string; password: string };
    const user = USERS[body.email];
    if (!user || body.password !== MOCK_PASSWORD) return problem(401, "Sai email hoặc mật khẩu.");
    session.set(body.email);
    return HttpResponse.json(tokenFor(user));
  }),
  http.post(`${API}/auth/refresh`, () => {
    const user = sessionUser();
    return user ? HttpResponse.json(tokenFor(user)) : problem(401, "Chưa đăng nhập.");
  }),
  http.post(`${API}/auth/logout`, () => {
    session.set(null);
    return new HttpResponse(null, { status: 204 });
  }),
  http.get(`${API}/me`, () => {
    const user = sessionUser();
    return user ? HttpResponse.json(user) : problem(401, "Chưa đăng nhập.");
  }),
  http.get(`${API}/meta`, () => HttpResponse.json(META)),
];

export const handlers = [
  ...authHandlers, ...runsHandlers, ...referenceHandlers, ...evidenceHandlers, ...adminHandlers, ...browserHandlers, ...humanTaskHandlers, ...proxyHandlers,
  ...(typeof EventSource === "undefined" ? [] : sseHandlers()),
];
