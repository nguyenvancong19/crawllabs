/** The repo's default config files (`config/defaults/*.yaml`), seeded as the first active versions. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

import type { ConfigKind } from "./configs.ts";

export const CONFIG_FILES: Readonly<Record<ConfigKind, string>> = {
  keywords: "keywords.yaml",
  sources: "sources.yaml",
  llm: "llm.yaml",
  classify: "classify_rules.yaml",
  risk: "risk_rules.yaml",
  scoring: "scoring.yaml",
  export: "export_columns.yaml",
  budget: "budget.yaml",
  notify: "notify.yaml",
};

export function readDefaultConfigs(dir: string): Partial<Record<ConfigKind, Record<string, unknown>>> {
  const present = new Set(readdirSync(dir));
  return Object.fromEntries(
    Object.entries(CONFIG_FILES)
      .filter(([, file]) => present.has(file))
      .map(([kind, file]) => [kind, parse(readFileSync(join(dir, file), "utf8")) as Record<string, unknown>]),
  );
}
