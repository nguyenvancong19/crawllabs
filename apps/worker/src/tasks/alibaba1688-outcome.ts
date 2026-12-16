import { htmlToText } from "@sourcinghub/core";
import type { Browser1688Page } from "@sourcinghub/infra";

export interface Url1688Issue { readonly code: string; readonly detail: string }
const KNOWN_CODES = new Set(["CAPTCHA", "LOGIN_REQUIRED", "TIMEOUT", "DNS", "TLS", "HTTP_4XX", "HTTP_5XX", "RATE_LIMITED", "PROVIDER_ERROR", "COMPANY_PAYLOAD_INVALID", "COMPANY_PAYLOAD_TIMEOUT", "COMPANY_ADAPTER_UNAVAILABLE"]);
const ERROR_TEXT = /(?:页面|网页|商品|店铺|链接)[^。\n]{0,18}(?:不存在|已删除|已下架|无法访问|无法找到|已失效)|(?:系统|服务器|服务)(?:繁忙|异常|错误|出错)|访问(?:出错|异常)|请求失败|请稍后再试|sorry[^\n]{0,40}(?:not found|unavailable)|page not found|service unavailable|internal server error/i;

export function page1688Issue(page: Browser1688Page): Url1688Issue | null {
  const explicit = page.reason?.trim();
  if (page.status === "captcha") return { code: "CAPTCHA", detail: explicit || "1688 yêu cầu xác minh CAPTCHA" };
  if (page.status === "login_required") return { code: "LOGIN_REQUIRED", detail: explicit || "1688 yêu cầu đăng nhập hoặc phiên đã hết hạn" };
  if (page.http_status >= 400) return { code: page.http_status >= 500 ? "HTTP_5XX" : "HTTP_4XX", detail: `Trang 1688 trả lỗi HTTP ${page.http_status}${explicit ? `: ${explicit}` : ""}` };
  if (page.status !== "ok") return { code: page.reason_code && KNOWN_CODES.has(page.reason_code) ? page.reason_code : page.status === "timeout" ? "TIMEOUT" : "PROVIDER_ERROR", detail: explicit || "Không tải được trang 1688" };
  const { title, text } = htmlToText(page.html);
  if (/chrome-error:|edge-error:/i.test(page.final_url)) return { code: "PROVIDER_ERROR", detail: "Trình duyệt hiển thị trang lỗi khi mở 1688" };
  if (!text.trim()) return { code: "PROVIDER_ERROR", detail: "Trang 1688 trống hoặc không tải được nội dung" };
  const short = text.length <= 1_500;
  if (short && /访问过于频繁|请求过于频繁|操作频繁|too many requests/i.test(text)) return { code: "RATE_LIMITED", detail: "1688 giới hạn truy cập: yêu cầu quá thường xuyên" };
  if (short && /请完成(?:安全)?验证|请拖动滑块|安全验证|验证码验证/.test(text)) return { code: "CAPTCHA", detail: "1688 hiển thị trang yêu cầu xác minh CAPTCHA" };
  if ((title && (ERROR_TEXT.test(title) || /^(?:404|403|500|502|503)(?:\s|$)/.test(title))) || (short && ERROR_TEXT.test(text))) {
    return { code: "PROVIDER_ERROR", detail: `Trang 1688 báo lỗi: ${(title || text).replace(/\s+/g, " ").slice(0, 240)}` };
  }
  return null;
}

/** Called where the pipeline would hand the URL to a person, after normal handling. */
export function needsHuman1688(page: Browser1688Page | undefined, attempts: number, limit: number): boolean {
  return page?.requires_human === true || attempts >= limit;
}
