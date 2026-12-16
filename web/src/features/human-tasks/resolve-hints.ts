import { ApiError } from "@/api/problem";

/** 409 codes from POST /resolve that mean "not done yet — keep the browser open". */
export type KeepOpenCode = "STILL_ON_LOGIN_PAGE" | "CAPTCHA_DETECTED" | "SESSION_NOT_CONFIRMED";

export interface ResolveHint {
  code: KeepOpenCode | "OTHER";
  title: string;
  description: string;
}

const HINTS: Record<KeepOpenCode, Omit<ResolveHint, "code">> = {
  STILL_ON_LOGIN_PAGE: {
    title: "Trình duyệt vẫn đang ở trang đăng nhập",
    description: "Hãy đăng nhập xong tài khoản 1688 trong khung trình duyệt từ xa (đến khi thấy trang chủ hoặc trang tìm kiếm), rồi bấm “Đã xong” lần nữa.",
  },
  CAPTCHA_DETECTED: {
    title: "Vẫn còn bước xác minh (CAPTCHA)",
    description: "Trang 1688 đang hiện ô xác minh. Hãy tự hoàn thành bước xác minh trong khung trình duyệt từ xa, đợi trang tải xong rồi bấm “Đã xong”.",
  },
  SESSION_NOT_CONFIRMED: {
    title: "Chưa xác nhận được phiên đăng nhập",
    description: "Hệ thống chưa thấy phiên 1688 hợp lệ. Hãy mở một trang bất kỳ của 1688 trong khung trình duyệt từ xa để kiểm tra đã đăng nhập, rồi bấm “Đã xong”.",
  },
};

const KEEP_OPEN = new Set<string>(Object.keys(HINTS));

/** A hint to show while keeping the session open, or null when the error is not a keep-open 409. */
export function resolveHint(error: unknown): ResolveHint | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const code = error.code ?? "";
  if (KEEP_OPEN.has(code)) return { code: code as KeepOpenCode, ...HINTS[code as KeepOpenCode] };
  if (error.extra.action === "keep_open") {
    return { code: "OTHER", title: "Chưa hoàn tất", description: error.message };
  }
  return null;
}
