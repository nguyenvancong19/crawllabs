import type { ConfigKind, Role } from "@/api/types";
import { hasRole } from "@/auth/roles";

export const CONFIG_KINDS = [
  "keywords", "sources", "llm", "classify", "risk", "scoring", "export", "budget", "notify",
] as const satisfies readonly ConfigKind[];

/** Kinds that touch money, credentials or outbound traffic: only admins may change them. */
export const ADMIN_ONLY_KINDS: ReadonlySet<ConfigKind> = new Set(["sources", "llm", "budget", "notify"]);

export function canEditKind(role: Role | undefined, kind: ConfigKind): boolean {
  return hasRole(role, ADMIN_ONLY_KINDS.has(kind) ? "admin" : "operator");
}

export function isConfigKind(value: string): value is ConfigKind {
  return (CONFIG_KINDS as readonly string[]).includes(value);
}
