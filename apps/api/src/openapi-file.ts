/** Writes and checks the committed OpenAPI snapshot consumed by web codegen (drift gate). */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { OPERATIONS, openapiDocument } from "@sourcinghub/contracts";

export const DEFAULT_OPENAPI_PATH = fileURLToPath(new URL("../../../web/src/api/openapi.json", import.meta.url));

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
  );
}

export function renderOpenapi(): string {
  return `${JSON.stringify(sortKeys(openapiDocument(OPERATIONS)), null, 2)}\n`;
}

export function writeOpenapi(path: string = DEFAULT_OPENAPI_PATH): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, renderOpenapi(), "utf8");
}

/** True when the file on disk matches the contract exactly. */
export function isOpenapiCurrent(path: string = DEFAULT_OPENAPI_PATH): boolean {
  return existsSync(path) && readFileSync(path, "utf8") === renderOpenapi();
}
