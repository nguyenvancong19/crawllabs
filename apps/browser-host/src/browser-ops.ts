/**
 * What the agent does inside a running profile, over its local CDP: check whether the site session
 * is still logged in, open a page for the person at the VNC screen, summarise cookies (counts only).
 * Login and CAPTCHA pages are only recognised, never acted on (contract 9.4).
 */
import { chromium, type Browser, type Page } from "playwright-core";

import { AgentError, type Session } from "./sessions.ts";

export interface SessionCheckSpec {
  readonly url: string;
  readonly loginUrlPatterns: readonly string[];
  readonly captchaUrlPatterns: readonly string[];
  readonly captchaSelectors: readonly string[];
}

export interface SessionCheckResult {
  readonly loggedIn: boolean;
  readonly captcha: boolean;
  readonly finalUrl: string;
  readonly note: string;
}

const NAVIGATION_TIMEOUT_MS = 30_000;
const SETTLE_MS = 2_000;

// CDP Page objects belong to a connection. Keep the stable target id so later
// connections can find the very tab the person is solving, even after redirects.
const humanTargets = new WeakMap<Session, string>();

async function targetId(browser: Browser, page: Page): Promise<string> {
  const cdp = await browser.contexts()[0]!.newCDPSession(page);
  try {
    return (await cdp.send("Target.getTargetInfo")).targetInfo.targetId;
  } finally {
    await cdp.detach();
  }
}

export async function pageForPerson(browser: Browser, session: Session): Promise<Page | null> {
  const id = humanTargets.get(session);
  if (!id) return null;
  for (const page of contextOf(browser).pages()) {
    if (await targetId(browser, page).catch(() => null) === id) return page;
  }
  humanTargets.delete(session);
  return null;
}

export async function keepPageForPerson(browser: Browser, session: Session, page: Page): Promise<void> {
  humanTargets.set(session, await targetId(browser, page));
  await page.bringToFront();
}

const operations = new WeakMap<Session, Promise<void>>();
/** Serialise automation connections per profile, including maintenance session checks. */
export async function withBrowser<T>(session: Session, fn: (browser: Browser) => Promise<T>): Promise<T> {
  const previous = operations.get(session) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; });
  operations.set(session, current);
  await previous;
  try { return await useBrowser(session, fn); }
  finally {
    release();
    if (operations.get(session) === current) operations.delete(session);
  }
}

async function useBrowser<T>(session: Session, fn: (browser: Browser) => Promise<T>): Promise<T> {
  let browser: Browser;
  try {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${session.cdpPort}`, { timeout: 10_000 });
  } catch (error) {
    throw new AgentError(502, `Không kết nối được Chromium của profile: ${(error as Error).message}`);
  }
  try {
    return await fn(browser);
  } finally {
    // For a CDP connection this only disconnects; the profile's browser keeps running.
    await browser.close().catch(() => undefined);
  }
}

function contextOf(browser: Browser) {
  const context = browser.contexts()[0];
  if (!context) throw new AgentError(502, "Chromium không có ngữ cảnh mặc định");
  return context;
}

/** Pure decision from where the browser ended up (unit-tested). */
export function classifyLanding(finalUrl: string, spec: SessionCheckSpec, captchaElement: boolean): SessionCheckResult {
  const url = finalUrl.toLowerCase();
  const loginPage = spec.loginUrlPatterns.some((p) => url.includes(p.toLowerCase()));
  // Login pages embed a slider widget themselves: there the person has to log in, not "solve a CAPTCHA".
  const captcha = !loginPage && (captchaElement || spec.captchaUrlPatterns.some((p) => url.includes(p.toLowerCase())));
  const note = captcha ? "Gặp trang xác minh (CAPTCHA)" : loginPage ? "Bị chuyển về trang đăng nhập" : "Đã đăng nhập";
  return { loggedIn: !captcha && !loginPage, captcha, finalUrl, note };
}

export async function hasCaptchaElement(page: Page, selectors: readonly string[]): Promise<boolean> {
  for (const selector of selectors) {
    if (await page.locator(selector).first().isVisible().catch(() => false)) return true;
  }
  const text = await page.locator("body").innerText({ timeout: 2_000 }).catch(() => "");
  return text.length <= 1_500 && /请完成(?:安全)?验证|请拖动滑块|安全验证|验证码验证/.test(text);
}

export async function checkSession(session: Session, spec: SessionCheckSpec): Promise<SessionCheckResult> {
  return withBrowser(session, async (browser) => {
    const humanPage = await pageForPerson(browser, session);
    if (humanPage) {
      const result = classifyLanding(humanPage.url(), spec, await hasCaptchaElement(humanPage, spec.captchaSelectors));
      const url = new URL(humanPage.url());
      if (url.protocol !== "https:" || !(url.hostname === "1688.com" || url.hostname.endsWith(".1688.com"))) {
        return { ...result, loggedIn: false, note: "Trang đang xử lý chưa trở lại 1688" };
      }
      // Never replace or close the challenge while the person presses Đã xong.
      return result;
    }
    const page = await contextOf(browser).newPage();
    try {
      await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS }).catch(() => undefined);
      await page.waitForTimeout(SETTLE_MS);
      return classifyLanding(page.url(), spec, await hasCaptchaElement(page, spec.captchaSelectors));
    } finally {
      await page.close().catch(() => undefined);
    }
  });
}

/** Opens (or focuses) a tab on `url` for the person working through VNC. */
export async function openForPerson(session: Session, url: string): Promise<void> {
  await withBrowser(session, async (browser) => {
    const context = contextOf(browser);
    const blank = context.pages().find((p) => p.url() === "about:blank");
    const page = blank ?? (await context.newPage());
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS }).catch(() => undefined);
    await page.bringToFront();
  });
}

export interface CookieSummary {
  readonly total: number;
  readonly domains: readonly { domain: string; count: number; httpOnly: number; session: number }[];
}

/** Counts per domain; cookie names and values never leave the host. */
export async function cookieSummary(session: Session): Promise<CookieSummary> {
  return withBrowser(session, async (browser) => {
    const cdp = await browser.newBrowserCDPSession();
    const { cookies } = (await cdp.send("Storage.getCookies")) as { cookies: { domain: string; httpOnly: boolean; session: boolean }[] };
    const byDomain = new Map<string, { domain: string; count: number; httpOnly: number; session: number }>();
    for (const cookie of cookies) {
      const domain = cookie.domain.replace(/^\./, "");
      const entry = byDomain.get(domain) ?? { domain, count: 0, httpOnly: 0, session: 0 };
      entry.count++;
      if (cookie.httpOnly) entry.httpOnly++;
      if (cookie.session) entry.session++;
      byDomain.set(domain, entry);
    }
    return { total: cookies.length, domains: [...byDomain.values()].sort((a, b) => b.count - a.count) };
  });
}
