/** Small response helpers shared by handlers. */
import { ApiError } from "../http/errors.ts";

export const iso = (date: Date) => date.toISOString();
export const isoOrNull = (date: Date | null | undefined) => (date ? date.toISOString() : null);

/** Opaque cursors: base64url of a number (id or offset). */
export const encodeCursor = (value: number) => Buffer.from(String(value)).toString("base64url");

export function decodeCursor(cursor: string | undefined): number | null {
  if (!cursor) return null;
  const value = Number(Buffer.from(cursor, "base64url").toString());
  if (!Number.isInteger(value) || value < 0) throw new ApiError(422, "cursor không hợp lệ.", "INVALID_CURSOR");
  return value;
}

export function notFound(what: string): never {
  throw new ApiError(404, `Không tìm thấy ${what}.`, "NOT_FOUND");
}
