import type { Problem } from "./types";

/** RFC 9457 problem details turned into a typed error the UI can map onto form fields. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly fieldErrors: Readonly<Record<string, string>>;
  readonly extra: Readonly<Record<string, unknown>>;

  constructor(status: number, message: string, options: Partial<Pick<ApiError, "code" | "fieldErrors" | "extra">> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = options.code;
    this.fieldErrors = options.fieldErrors ?? {};
    this.extra = options.extra ?? {};
  }
}

const FALLBACK_MESSAGES: Record<number, string> = {
  401: "Phiên đăng nhập đã hết hạn.",
  403: "Bạn không có quyền thực hiện thao tác này.",
  404: "Không tìm thấy dữ liệu.",
  429: "Thao tác quá nhanh, vui lòng thử lại sau ít phút.",
  501: "Chức năng này chưa được triển khai.",
};

function isProblem(value: unknown): value is Problem {
  return typeof value === "object" && value !== null && "status" in value && "title" in value;
}

/** `body.brand_keys.0` → `brand_keys.0` so it matches react-hook-form field names. */
function toFieldName(path: string): string {
  return path.replace(/^(body|query|path)\./, "");
}

export function toApiError(body: unknown, status: number): ApiError {
  if (!isProblem(body)) {
    return new ApiError(status, FALLBACK_MESSAGES[status] ?? "Đã có lỗi xảy ra, vui lòng thử lại.");
  }
  const fieldErrors = Object.fromEntries((body.errors ?? []).map((e) => [toFieldName(e.path), e.message]));
  const known = new Set(["type", "title", "status", "detail", "instance", "code", "errors"]);
  const extra = Object.fromEntries(Object.entries(body).filter(([key]) => !known.has(key)));
  const message = body.detail ?? FALLBACK_MESSAGES[status] ?? body.title;
  return new ApiError(status, message, { code: body.code ?? undefined, fieldErrors, extra });
}

/** Unwrap an openapi-fetch result: return data or throw ApiError. */
export function unwrap<T>(result: { data?: T; error?: unknown; response: Response }): T {
  if (result.error !== undefined || !result.response.ok) {
    throw toApiError(result.error, result.response.status);
  }
  return result.data as T;
}
