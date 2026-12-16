import type { JsonPatchOp } from "@/api/types";
import type { Tone } from "@/lib/tones";

export interface DiffRow {
  op: JsonPatchOp["op"];
  label: string;
  tone: Tone;
  path: string;
  value: string | null;
}

const OP: Record<JsonPatchOp["op"], { label: string; tone: Tone }> = {
  add: { label: "Thêm", tone: "success" },
  remove: { label: "Xóa", tone: "danger" },
  replace: { label: "Sửa", tone: "warning" },
  move: { label: "Chuyển", tone: "info" },
  copy: { label: "Sao chép", tone: "info" },
  test: { label: "Kiểm", tone: "neutral" },
};

const MAX_VALUE_CHARS = 160;

/** `/weights/brand_match` → `weights › brand_match` (RFC 6901 unescaped). */
export function prettyPointer(pointer: string): string {
  if (pointer === "" || pointer === "/") return "(toàn bộ)";
  return pointer
    .replace(/^\//, "")
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
    .join(" › ");
}

export function previewValue(value: unknown): string | null {
  if (value === undefined) return null;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS - 1)}…` : text;
}

export function toDiffRows(ops: JsonPatchOp[] | null | undefined): DiffRow[] {
  return (ops ?? []).map((op) => ({
    op: op.op,
    ...OP[op.op],
    path: op.op === "move" || op.op === "copy" ? `${prettyPointer(op.from ?? "")} → ${prettyPointer(op.path)}` : prettyPointer(op.path),
    value: op.op === "remove" ? null : previewValue(op.value),
  }));
}
