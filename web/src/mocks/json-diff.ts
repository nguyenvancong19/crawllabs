import type { JsonPatchOp } from "@/api/types";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const escape = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");

/** Minimal RFC 6902 diff (objects recurse, arrays/scalars replace) — good enough for mocks. */
export function jsonDiff(before: unknown, after: unknown, path = ""): JsonPatchOp[] {
  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    return keys.flatMap((key) => {
      const child = `${path}/${escape(key)}`;
      if (!(key in after)) return [{ op: "remove" as const, path: child }];
      if (!(key in before)) return [{ op: "add" as const, path: child, value: after[key] }];
      return jsonDiff(before[key], after[key], child);
    });
  }
  return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ op: "replace", path: path || "/", value: after }];
}
