/** Human message for a caught error (ApiError already carries the problem detail). */
export function errorMessage(error: unknown, fallback = "Đã có lỗi xảy ra, vui lòng thử lại."): string {
  return error instanceof Error && error.message ? error.message : fallback;
}
