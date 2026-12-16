import type { ReactNode } from "react";

import type { Role } from "@/api/types";

import { useAuth } from "./auth-context";
import { hasRole } from "./roles";

/** Renders children only for users with at least `role` (UI hint; the API enforces it too). */
export function RequireRole({ role, children, fallback = null }: { role: Role; children: ReactNode; fallback?: ReactNode }) {
  const { user } = useAuth();
  return <>{hasRole(user?.role, role) ? children : fallback}</>;
}

/** Hook form of RequireRole for disabling (rather than hiding) controls. */
export function useHasRole(role: Role): boolean {
  const { user } = useAuth();
  return hasRole(user?.role, role);
}
