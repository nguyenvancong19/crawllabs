import { type Page } from "playwright-core";
import { classifyLanding, hasCaptchaElement, keepPageForPerson, pageForPerson, withBrowser, type SessionCheckResult } from "./browser-ops.ts";
import { readCompanyCards } from "./company-dom.ts";
import { AgentError, type Session } from "./sessions.ts";
import { captureCompanySearch, companyLinks, companyPageMatches, diagnosticSummary, decodeKeyword, type CompanySearchSpec } from "./company-search.ts";

export interface Read1688Spec {
  url: string;
  login_url_patterns: readonly string[];
  captcha_url_patterns: readonly string[];
  captcha_selectors: readonly string[];
  company_search?: CompanySearchSpec;
}
export function allowed1688Url(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "https:" && !u.username && !u.password && !u.port && (u.hostname === "1688.com" || u.hostname.endsWith(".1688.com"));
  } catch { return false; }
}

async function blocked(page: Page, spec: Read1688Spec) {
  const captcha = await hasCaptchaElement(page, spec.captcha_selectors);
  return classifyLanding(page.url(), { url: spec.url, loginUrlPatterns: spec.login_url_patterns, captchaUrlPatterns: spec.captcha_url_patterns, captchaSelectors: spec.captcha_selectors }, captcha);
}

export function navigation1688Failure(error: unknown): { status: "timeout" | "network_error"; reason_code: string; reason: string } {
  const message = error instanceof Error ? error.message : String(error);
  const timeout = /timeout|timed.out/i.test(message) || (error instanceof Error && error.name === "TimeoutError");
  const code = timeout ? "TIMEOUT" : /NAME_NOT_RESOLVED|DNS|ENOTFOUND/i.test(message) ? "DNS" : /CERT_|SSL_|TLS/i.test(message) ? "TLS" : "PROVIDER_ERROR";
  const detail = timeout ? "Trang 1688 tải quá thời gian cho phép" : "Không tải được trang 1688";
  return { status: timeout ? "timeout" : "network_error", reason_code: code, reason: `${detail}: ${message.slice(0, 400)}` };
}

/** Observe a challenge once more after normal loading; do not click or solve it. */
export async function settle1688Challenge(
  initial: SessionCheckResult,
  check: () => Promise<SessionCheckResult>,
  wait: () => Promise<void>,
): Promise<SessionCheckResult> {
  if (!initial.captcha) return initial;
  await wait();
  return check();
}

/** Keep login/CAPTCHA tabs for the person; close successfully read or failed crawler tabs. */
export async function read1688(session: Session, spec: Read1688Spec) {
  if (!allowed1688Url(spec.url)) throw new AgentError(422, "Chỉ cho phép URL HTTPS của 1688");
  if (spec.company_search) {
    const u = new URL(spec.url);
    const raw = u.search.slice(1).split("&").find(p => p.startsWith("keywords="))?.slice(9);
    if (u.hostname !== "s.1688.com" || u.pathname !== "/company/company_search.htm"
      || raw === undefined || decodeKeyword(raw) !== spec.company_search.keyword
      || Number(u.searchParams.get("beginPage") ?? 1) !== spec.company_search.page) {
      throw new AgentError(422, "URL company search không khớp từ khóa/số trang");
    }
  }
  return withBrowser(session, async (browser) => {
    const context = browser.contexts()[0];
    if (!context) throw new AgentError(502, "Profile không có ngữ cảnh trình duyệt");
    const retained = await pageForPerson(browser, session);
    const page = retained ?? await context.newPage();
    const capture = spec.company_search ? captureCompanySearch(page, spec.company_search) : null;
    let keepForPerson = false;
    try {
      // A top-level redirect to a non-1688 public site may be a login redirect. It is detected
      // below, never scraped. Internal destinations are refused before navigation.
      await page.route("**/*", async (route) => {
        const u = new URL(route.request().url());
        const host = u.hostname.toLowerCase();
        if (!/^https?:$/.test(u.protocol) || host === "0.0.0.0" || host === "localhost" || host.endsWith(".local") || /^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(host) || host.startsWith("[")) return route.abort();
        return route.continue();
      });
      let response;
      try {
        // After manual verification, search must request its payload again on this same profile.
        if (!retained || page.url() !== spec.url || capture) response = await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      } catch (error) {
        return { ...navigation1688Failure(error), requires_human: false, final_url: page.url(), http_status: 0, html: "", links: [], screenshot: null };
      }
      await page.waitForTimeout(2_000);
      const check = () => blocked(page, spec);
      const settle = (state: SessionCheckResult) => settle1688Challenge(state, check, () => page.waitForTimeout(4_000));
      let state = await settle(await check());
      if (state.loggedIn && allowed1688Url(page.url())) {
        await page.locator('a[href*="1688.com"]').first().waitFor({ state: "attached", timeout: 8_000 }).catch(() => undefined);
        await page.evaluate(() => window.scrollBy(0, Math.max(600, window.innerHeight)));
        await page.waitForTimeout(800);
        state = await settle(await check());
      }
      if (!state.loggedIn || !allowed1688Url(page.url())) {
        await keepPageForPerson(browser, session, page);
        keepForPerson = true;
        return { status: state.captcha ? "captcha" as const : "login_required" as const, requires_human: true, reason_code: state.captcha ? "CAPTCHA" : "LOGIN_REQUIRED", reason: state.captcha ? "1688 yêu cầu xác minh CAPTCHA" : "1688 chuyển tới đăng nhập hoặc ra ngoài trang 1688", final_url: page.url(), http_status: response?.status() ?? 200, html: "", links: [], screenshot: null };
      }
      if (response && response.status() >= 400) {
        return { status: "page_error" as const, requires_human: [401, 403, 404, 410].includes(response.status()), reason_code: response.status() >= 500 ? "HTTP_5XX" : "HTTP_4XX", reason: `Trang 1688 trả lỗi HTTP ${response.status()}`, final_url: page.url(), http_status: response.status(), html: "", links: [], screenshot: null };
      }
      if (capture) {
        for (let attempt = 0; attempt < 16 && !capture.data() && !capture.error(); attempt++) await page.waitForTimeout(500);
        state = await check();
        if (!state.loggedIn || !allowed1688Url(page.url())) {
          await keepPageForPerson(browser, session, page);
          keepForPerson = true;
          return { status: state.captcha ? "captcha" as const : "login_required" as const, requires_human: true,
            reason_code: state.captcha ? "CAPTCHA" : "LOGIN_REQUIRED", reason: "1688 yêu cầu xác minh khi tải dữ liệu công ty",
            final_url: page.url(), http_status: response?.status() ?? 200, html: "", links: [], screenshot: null };
        }
      }
      let dom: Awaited<ReturnType<typeof readCompanyCards>> | null = null;
      const diagnostic = capture?.diagnostics();
      if (capture && spec.company_search && diagnostic) {
        if (!companyPageMatches(page.url(), spec.company_search)) {
          diagnostic.dom_status = "wrong_target";
          return { status: "page_error" as const, requires_human: false, reason_code: "CONTENT_MISMATCH",
            reason: `Trang tìm kiếm đã đổi từ khóa hoặc số trang. ${diagnosticSummary(diagnostic)}`,
            search_diagnostics: diagnostic, final_url: page.url(), http_status: response?.status() ?? 200, html: "", links: [], screenshot: null };
        }
        if (!capture.data()) {
          try { dom = await page.evaluate(readCompanyCards); } catch { /* unreadable, never assume empty */ }
          diagnostic.dom_cards = dom?.cards ?? 0; diagnostic.dom_links = dom?.links.length ?? 0;
          diagnostic.dom_status = !dom ? "unreadable" : (dom.active_page !== null && dom.active_page !== spec.company_search.page)
            || (spec.company_search.page > 1 && dom.active_page === null) ? "wrong_page" : dom.links.length ? "cards" : "unreadable";
          if (diagnostic.dom_status !== "cards") dom = null;
        }
        // A challenge or navigation may arrive while the fallback examines the page.
        state = await check();
        if (!state.loggedIn || !allowed1688Url(page.url())) {
          await keepPageForPerson(browser, session, page); keepForPerson = true;
          return { status: state.captcha ? "captcha" as const : "login_required" as const, requires_human: true,
            reason_code: state.captcha ? "CAPTCHA" : "LOGIN_REQUIRED", reason: "1688 yêu cầu xác minh khi đọc thẻ công ty",
            search_diagnostics: diagnostic, final_url: page.url(), http_status: response?.status() ?? 200, html: "", links: [], screenshot: null };
        }
        if (!companyPageMatches(page.url(), spec.company_search)) {
          diagnostic.dom_status = "wrong_target";
          return { status: "page_error" as const, requires_human: false, reason_code: "CONTENT_MISMATCH",
            reason: `Trang đã đổi mục tiêu khi đang đọc kết quả. ${diagnosticSummary(diagnostic)}`, search_diagnostics: diagnostic,
            final_url: page.url(), http_status: response?.status() ?? 200, html: "", links: [], screenshot: null };
        }
        Object.assign(diagnostic, { ...capture.diagnostics(), dom_cards: diagnostic.dom_cards, dom_links: diagnostic.dom_links, dom_status: diagnostic.dom_status });
        if (!capture.data() && !dom) return { status: "page_error" as const, requires_human: false,
          reason_code: capture.error() ? "COMPANY_PAYLOAD_INVALID" : "COMPANY_PAYLOAD_TIMEOUT",
          reason: `Không đọc được dữ liệu công ty bằng mạng hoặc thẻ trên trang; chưa thể kết luận không có kết quả. ${diagnosticSummary(diagnostic)}`,
          search_diagnostics: diagnostic, final_url: page.url(), http_status: response?.status() ?? 200, html: "", links: [], screenshot: null };
        diagnostic.method = capture.data() ? "network" : "dom";
      }
      const company = capture?.data();
      const links = company ? companyLinks(company) : dom ? dom.links : await page.locator("a[href]").evaluateAll((anchors) => anchors.slice(0, 3_000).map((a) => {
        const anchor = a as HTMLAnchorElement;
        const text = [anchor.textContent, anchor.getAttribute("title"), anchor.querySelector("img")?.getAttribute("alt")].filter(Boolean).join(" ").trim().slice(0, 500);
        const unrelated = anchor.closest('footer, nav, [class*="recommend"], [class*="related"], [class*="guess"], [id*="recommend"]');
        let card: HTMLElement = anchor;
        for (let i = 0; i < 4 && card.parentElement; i++) {
          const parent = card.parentElement;
          if ((parent.innerText ?? "").length > 2_000 || parent.querySelectorAll('a[href*="detail.1688.com/offer/"]').length > 1) break;
          const shops = new Set(Array.from(parent.querySelectorAll<HTMLAnchorElement>('a[href*="1688.com"]')).flatMap(link => {
            try { const host = new URL(link.href).hostname; return /^[a-z0-9-]+\.1688\.com$/.test(host) && !/^(?:www|s|detail|work|login|passport)\./.test(host) ? [host] : []; }
            catch { return []; }
          }));
          if (shops.size > 1) break;
          card = parent;
        }
        const seller = /进入(?:商店|店铺)|店铺首页|旺铺|供应商|公司首页/.test(text) || !!anchor.closest('[class*="seller"], [class*="supplier"], [class*="company-info"], [class*="shop-info"]');
        const role = unrelated ? "other" as const : seller ? "seller" as const : /关于|简介|档案|联系|公司介绍/.test(text) ? "profile" as const : "result" as const;
        return { url: anchor.href, text, context: (card.innerText ?? text).slice(0, 2_000), role };
      }));
      const html = await page.content();
      const contentHtml = await page.evaluate(() => {
        const root = document.documentElement.cloneNode(true) as HTMLElement;
        root.querySelectorAll('script, style, noscript, footer, nav, [class*="recommend"], [class*="related"], [class*="guess"], [id*="recommend"]').forEach(node => node.remove());
        return root.outerHTML;
      });
      if (Buffer.byteLength(html) > 8 * 1024 * 1024) throw new AgentError(502, "Trang 1688 vượt giới hạn 8 MiB");
      const screenshot = await page.screenshot({ type: "png", timeout: 5_000 }).catch(() => null);
      return { status: "ok" as const, requires_human: false, requested_url: spec.url, final_url: page.url(), http_status: response?.status() ?? 200, html, content_html: contentHtml, links, screenshot: screenshot?.toString("base64") ?? null,
        ...(diagnostic ? { search_diagnostics: diagnostic } : {}),
        ...((company || dom) && spec.company_search ? { company_search: {
          keyword: spec.company_search.keyword, page: spec.company_search.page, page_count: company?.pageCount ?? null,
          supplier_count: company?.suppliers.length ?? dom?.cards ?? 0, request_id: company?.requestId ?? null, suppliers: company?.suppliers ?? [], method: company ? "network" as const : "dom" as const,
        } } : {}) };
    } finally {
      capture?.dispose();
      // Routes belong to the automation connection, not to the person's VNC session.
      await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => undefined);
      if (!keepForPerson) await page.close().catch(() => undefined);
    }
  });
}
